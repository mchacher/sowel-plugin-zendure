/**
 * The setpoint of one battery (spec 003): the lease, the pace of the writes,
 * the check against the battery's own reports, and the return to rest.
 *
 * It decides no power. It carries what Sowel asks, and stops when Sowel is
 * silent, because the battery would keep its last setpoint for ever.
 */

import type { PowerWrite } from "./client.js";
import type { ControlState } from "./report.js";
import type { Logger } from "./sowel-api.js";

/** A setpoint not renewed for this long ends (contract with core spec 273). */
export const LEASE_MS = 60_000;
/** The battery drops a command that follows another by less than about 1.3 s. */
export const WRITE_GAP_MS = 2_000;
/** Its report shows a new limit after 2 to 3 s: one read sooner proves nothing. */
export const SETTLE_MS = 3_000;
/** Held at 0 this long, the battery is let to sleep: awake, it draws 20 to 35 W. */
export const NAP_AFTER_MS = 15 * 60_000;
/** Another controller took the battery twice within the window: leave it alone. */
export const OVERRIDE_WINDOW_MS = 10 * 60_000;
export const YIELD_MS = 5 * 60_000;
const MAX_OVERRIDES = 2;
/** Times one value is written and accepted without the battery ever showing it. */
const MAX_WRITES = 3;
/** A rest that does not take is tried for ever, but no longer at each read. */
export const REST_RETRY_MS = 60_000;
/** An older report proves nothing: the battery may have gone silent since. */
const FRESH_MS = 30_000;
/** Sowel gives all its plugins 4 s to stop: 2 s for the gap, the rest for the first write. */
const STOP_WRITE_MS = 1_800;
/** Stopped from its page, the plugin has no such limit: a lost write is sent again. */
const STOP_WRITES = 3;
/** Values written lately that a report may still show: it lags by one or two. */
const REMEMBERED = 4;
/** At its low limit the battery may set a small charge by itself (27 W measured). */
const OWN_CHARGE_W = 50;

const REST: PowerWrite = { inputLimit: 0, outputLimit: 0, smartMode: 0 };

export const YIELDED =
  'Something else commands the battery. In the Zendure app, switch "Add to HEMS" off for it. Sowel tries again within 5 minutes.';

export const UNRESTED =
  "The battery could not be put at rest: it may keep its last power. Start the plugin again, or set the power to 0 in the Zendure app.";

interface Goal {
  /** Watts, positive to charge; or the rest that ends a lease. */
  setpoint: number | "rest";
  /** Writes tried, and writes the battery accepted since it last showed the goal. */
  tries: number;
  accepted: number;
  /** A report has shown it. */
  seen: boolean;
  /** Its write failed, or the battery lost it: the next order writes it again. */
  stale: boolean;
  /** The write on its way, for the orders that ask the same thing meanwhile. */
  pending: Promise<void> | null;
}

interface Job {
  goal: Goal;
  /** What the write asks for: a sleeping rest is 0 too. */
  setpoint: number;
  write: PowerWrite;
  resolve: () => void;
  reject: (err: unknown) => void;
}

export interface CommanderDeps {
  send: (write: PowerWrite, signal: AbortSignal) => Promise<void>;
  /** Remembers, across a crash, that the battery may hold a setpoint of ours. */
  remember: (commanding: boolean) => void;
  /** A setpoint starts to be followed: read the battery faster. */
  onActive: () => void;
  log: Logger;
}

const now = () => performance.now();

export class Commander {
  private goal: Goal | null = null;
  private queued: Job | null = null;
  private pumping: Promise<void> | null = null;
  private readonly abort = new AbortController();
  private closed = false;

  private lease: ReturnType<typeof setTimeout> | undefined;
  private lastWriteAt = -Infinity;
  private last: { control: ControlState; readAt: number } | null = null;
  private limits: { min: number; max: number } | null = null;
  /** Setpoints of ours the battery may show, and those that may be in its flash. */
  private ours: number[] = [];
  private inFlash: number[] = [];
  /** The last setpoint of ours the battery showed: it stays there if it ignores the next ones. */
  private shown: number | null = null;
  /** After a crash nobody knows what was asked: until then, what it shows is ours. */
  private inheritsUntil: number | null = null;
  /** The battery has shown a setpoint of ours since the last takeover. */
  private held = false;
  private takeovers: number[] = [];
  private yieldedUntil = -Infinity;
  private idleSince: number | null = null;

  constructor(private readonly deps: CommanderDeps) {}

  /** What the battery accepts, from the last report that said it. */
  bounds(): { min: number; max: number } | null {
    return this.limits;
  }

  /** A setpoint or a rest is being followed. */
  isActive(): boolean {
    return this.goal !== null;
  }

  hasYielded(): boolean {
    return now() < this.yieldedUntil;
  }

  /**
   * Resolves when the battery accepted the setpoint, already holds it, or when
   * a newer one replaced it. Rejects when the battery refuses or does not answer.
   */
  async order(value: number): Promise<void> {
    if (this.closed) throw new Error("The Zendure plugin is stopping");
    if (this.hasYielded()) throw new Error(YIELDED);
    if (!this.limits) throw new Error("The battery does not say what power it accepts");
    const setpoint = clamp(value, this.limits);

    clearTimeout(this.lease);
    this.lease = setTimeout(() => {
      this.deps.log.warn({}, "No setpoint from Sowel for 60 s: the battery goes to rest");
      this.release();
    }, LEASE_MS);

    const fresh = !!this.last && now() - this.last.readAt < FRESH_MS;
    if (this.goal?.setpoint === setpoint && !this.goal.stale && (fresh || this.goal.pending)) {
      await this.goal.pending;
      return;
    }
    const goal = this.pursue(setpoint);
    if (fresh && this.isSettled() && this.last!.control.setpoint === setpoint) {
      this.note(setpoint);
      return;
    }
    await this.enqueue(goal, setpointWrite(setpoint));
  }

  /** The lease ends: the battery goes to rest, then is left alone. */
  release(): void {
    clearTimeout(this.lease);
    if (!this.goal || this.goal.setpoint === "rest") return;
    this.retry(this.pursue("rest"), REST);
  }

  /** Sowel died while it commanded this battery: the lease died with it. */
  recover(): void {
    // As if just written: the last write may be a second old, and what the
    // battery reports now may be older still.
    this.lastWriteAt = now();
    this.inheritsUntil = now() + SETTLE_MS;
    this.pursue("rest");
    this.deps.log.info("Sowel was commanding the battery when it stopped: checking it is at rest");
  }

  /** `readAt`: when the read was sent (`performance.now()`), not when it answered. */
  onReport(control: ControlState, readAt: number): void {
    // Without the setpoint it holds, nothing could be checked: no order then.
    if (control.setpoint !== null) this.limits = control.bounds ?? this.limits;
    this.last = { control, readAt };
    const goal = this.goal;
    // Calibrating, the battery ignores setpoints: nothing it shows means anything.
    if (!goal || control.calibrating) return;
    this.recognise(control, readAt);
    if (goal.setpoint === "rest") {
      if (this.isSettled()) this.checkRest(goal, control);
    } else if (control.setpoint !== null) {
      const expected = clamp(goal.setpoint, this.limits!);
      // Full, it closes the charge by itself; empty, the discharge.
      const closed = expected > 0 ? "full" : expected < 0 ? "empty" : null;
      const shows = holds(control, expected);
      if (!shows && closed && control.atLimit === closed) return;
      if (this.isTakenOver(control)) this.countTakeover(goal, control);
      if (this.goal === goal && this.isSettled()) this.checkSetpoint(goal, expected, control);
    }
  }

  /**
   * Puts the battery at rest if it was commanded, and tells whether it accepted.
   * No check: what the memory says is checked at the next start. Sowel stops
   * its plugins within 4 s, which leaves time for the first write only.
   */
  async stop(): Promise<boolean> {
    if (this.closed) return true;
    const commanding = this.goal !== null;
    this.close("The Zendure plugin is stopping");
    await this.pumping;
    if (!commanding) return true;
    let failure: unknown;
    for (let i = 0; i < STOP_WRITES; i++) {
      // The write cut short may have reached the battery: the rest must be the
      // last word, so it waits its turn like any other.
      await sleep(this.lastWriteAt + WRITE_GAP_MS - now());
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(), STOP_WRITE_MS);
      try {
        await this.deps.send(REST, deadline.signal);
        this.deps.log.info("Battery put at rest");
        return true;
      } catch (err) {
        failure = err;
      } finally {
        clearTimeout(timer);
        this.lastWriteAt = now();
      }
    }
    this.deps.log.error({ err: failure }, UNRESTED);
    return false;
  }

  /**
   * Another battery answers at the address: nothing more is said to this one.
   * It stays in the memory, and goes to rest if it comes back.
   */
  abandon(): void {
    const commanding = this.goal !== null;
    this.close("Another battery answers at this address");
    if (!commanding) return;
    this.deps.log.warn({}, "The battery that left may keep its last setpoint");
  }

  private close(reason: string): void {
    this.closed = true;
    clearTimeout(this.lease);
    this.goal = null;
    this.queued?.reject(new Error(reason));
    this.queued = null;
    this.abort.abort();
  }

  /**
   * The battery keeps in flash what is written while `smartMode` is 0, and runs
   * it after a power cut. That is the first setpoint of the lease, not the rest
   * that ended it: once at rest, the rest is written a second time.
   *
   * It ends at rest, or when someone else undid it three times. Never while
   * the battery shows a setpoint of ours, however long that takes.
   */
  private checkRest(goal: Goal, control: ControlState): void {
    if (isAtRest(control)) {
      if (goal.seen && goal.accepted > 0) {
        this.deps.log.info("Battery at rest, no longer commanded by Sowel");
        this.finish();
        return;
      }
      if (!goal.seen) goal.accepted = goal.tries = 0;
      goal.seen = true;
    } else if (control.setpoint !== null) {
      if (!this.isOurs(control) && goal.accepted >= MAX_WRITES) {
        this.deps.log.warn(
          { setpoint: control.setpoint },
          "Something else commands the battery: Sowel leaves it alone",
        );
        this.finish();
        return;
      }
    }
    if (goal.tries >= MAX_WRITES && now() - this.lastWriteAt < REST_RETRY_MS) return;
    this.retry(goal, REST);
  }

  private checkSetpoint(goal: Goal, expected: number, control: ControlState): void {
    if (holds(control, expected)) {
      goal.seen = true;
      goal.stale = false;
      goal.accepted = 0;
      this.napWhenIdle(goal, control);
      return;
    }
    if (goal.stale) return;
    // A write it lost, or a restart on an older setpoint of ours.
    if (goal.accepted < MAX_WRITES) {
      this.deps.log.debug({ setpoint: control.setpoint, expected }, "Setpoint lost, written again");
      this.retry(goal, setpointWrite(expected));
      return;
    }
    this.stepAside(control);
  }

  private recognise(control: ControlState, readAt: number): void {
    if (control.setpoint === null) return;
    if (this.inheritsUntil !== null || this.isOurs(control)) this.shown = control.setpoint;
    if (this.inheritsUntil !== null && readAt >= this.inheritsUntil) this.inheritsUntil = null;
  }

  private isTakenOver(control: ControlState): boolean {
    if (this.isOurs(control)) this.held = true;
    else if (this.held) return true;
    return false;
  }

  /** It ran a setpoint of ours, now one nobody here wrote. The next order takes it back, once. */
  private countTakeover(goal: Goal, control: ControlState): void {
    this.held = false;
    const at = now();
    this.takeovers = [...this.takeovers.filter((t) => at - t < OVERRIDE_WINDOW_MS), at];
    if (this.takeovers.length >= MAX_OVERRIDES) {
      this.stepAside(control);
      return;
    }
    // With a write on its way, a later report tells.
    if (this.isSettled()) goal.stale = true;
    this.deps.log.warn({ setpoint: control.setpoint }, "Something else changed the setpoint");
  }

  /**
   * Writing it back each time would make the power jump between two controllers.
   * To rest all the same: after a restart, what the battery shows may be an old
   * setpoint of ours that nobody would end. Another controller takes it back.
   */
  private stepAside(control: ControlState): void {
    this.deps.log.warn({ setpoint: control.setpoint }, YIELDED);
    this.yieldedUntil = now() + YIELD_MS;
    this.release();
  }

  private isOurs(control: ControlState): boolean {
    if (control.setpoint !== null && control.setpoint === this.shown) return true;
    return [...this.ours, ...this.inFlash].some((setpoint) =>
      holds(control, this.limits ? clamp(setpoint, this.limits) : setpoint),
    );
  }

  private note(setpoint: number): void {
    this.ours = [...this.ours, setpoint].slice(-REMEMBERED);
    // With `smartMode` at 0 when it arrives, a setpoint also goes to the flash.
    if (!this.last?.control.awake) {
      this.inFlash = [...this.inFlash, setpoint].slice(-REMEMBERED);
    }
  }

  /** The setpoint stays 0 and the lease goes on: the next setpoint wakes the battery. */
  private napWhenIdle(goal: Goal, control: ControlState): void {
    if (goal.setpoint !== 0 || !control.awake || control.backupW !== 0) {
      this.idleSince = null;
      return;
    }
    this.idleSince ??= now();
    if (now() - this.idleSince < NAP_AFTER_MS) return;
    this.idleSince = null;
    this.retry(goal, REST);
  }

  private pursue(setpoint: number | "rest"): Goal {
    const wasActive = this.goal !== null;
    const goal: Goal = {
      setpoint,
      tries: 0,
      accepted: 0,
      seen: false,
      stale: false,
      pending: null,
    };
    this.goal = goal;
    this.idleSince = null;
    // Before the first write: a crash right after it must be known.
    this.deps.remember(true);
    if (!wasActive) {
      if (setpoint !== "rest") this.deps.log.info({ setpoint }, "Sowel commands the battery");
      this.deps.onActive();
    }
    return goal;
  }

  private finish(): void {
    clearTimeout(this.lease);
    this.goal = null;
    this.ours = [];
    this.inFlash = [];
    this.shown = null;
    this.inheritsUntil = null;
    this.held = false;
    this.deps.remember(false);
  }

  /** The last report was read long enough after the last write, and none is on its way. */
  private isSettled(): boolean {
    return !this.pumping && !!this.last && this.last.readAt >= this.lastWriteAt + SETTLE_MS;
  }

  /** A write nobody waits for. Its failure is seen in the next report. */
  private retry(goal: Goal, write: PowerWrite): void {
    this.enqueue(goal, write).catch((err: unknown) => {
      this.deps.log.warn({ err }, "Could not write to the battery");
    });
  }

  private enqueue(goal: Goal, write: PowerWrite): Promise<void> {
    this.queued?.resolve(); // Not sent yet: the newest value wins.
    const pending = new Promise<void>((resolve, reject) => {
      const setpoint = write.inputLimit - write.outputLimit;
      this.queued = { goal, setpoint, write, resolve, reject };
    }).finally(() => (goal.pending = null));
    goal.pending = pending;
    this.pumping ??= this.pump();
    return pending;
  }

  /** One write at a time, never two within the gap. */
  private async pump(): Promise<void> {
    // Always waits at least once, so `pumping` is set before it is cleared; and
    // it is cleared in the same step as the last look at the queue.
    while (this.queued) {
      const wait = this.lastWriteAt + WRITE_GAP_MS - now();
      if (wait > 0) {
        await sleep(wait, this.abort.signal);
        continue;
      }
      const { goal, setpoint, write, resolve, reject } = this.queued;
      this.queued = null;
      goal.tries += 1;
      if (goal.setpoint !== "rest") this.note(setpoint);
      try {
        await this.deps.send(write, this.abort.signal);
        this.deps.log.debug({ ...write }, "Written to the battery");
        goal.accepted += 1;
        resolve();
      } catch (err) {
        goal.stale = true;
        reject(err);
      } finally {
        this.lastWriteAt = now();
      }
    }
    this.pumping = null;
  }
}

function setpointWrite(setpoint: number): PowerWrite {
  if (setpoint === 0) return { ...REST, smartMode: 1 };
  return setpoint > 0
    ? { acMode: 1, inputLimit: setpoint, outputLimit: 0, smartMode: 1 }
    : { acMode: 2, inputLimit: 0, outputLimit: -setpoint, smartMode: 1 };
}

function holds(control: ControlState, setpoint: number): boolean {
  if (control.setpoint === null) return false;
  if (control.setpoint === setpoint) return true;
  return (
    control.atLimit === "empty" &&
    setpoint <= 0 &&
    control.setpoint > 0 &&
    control.setpoint <= OWN_CHARGE_W
  );
}

const isAtRest = (control: ControlState) => holds(control, 0) && !control.awake;

function clamp(value: number, { min, max }: { min: number; max: number }): number {
  // `+ 0`: no -0.
  return Math.min(max, Math.max(min, Math.round(value))) + 0;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
  });
}
