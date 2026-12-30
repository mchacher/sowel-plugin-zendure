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
/** Times a rest is tried when the writes themselves fail. */
const MAX_REST_TRIES = 10;
/** At its low limit the battery may set a small charge by itself (27 W measured). */
const OWN_CHARGE_W = 50;

const REST: PowerWrite = { inputLimit: 0, outputLimit: 0, smartMode: 0 };

export const YIELDED =
  'Something else commands the battery. In the Zendure app, switch "Add to HEMS" off for it. Sowel tries again within 5 minutes.';

interface Goal {
  /** Watts, positive to charge; or the rest that ends a lease. */
  setpoint: number | "rest";
  /** Writes tried, and writes the battery accepted. */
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
  private overrides: number[] = [];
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

    if (this.goal?.setpoint === setpoint && !this.goal.stale) {
      await this.goal.pending;
      return;
    }
    const goal = this.pursue(setpoint);
    if (this.isSettled() && this.last!.control.setpoint === setpoint) {
      this.dropQueued();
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
    this.pursue("rest");
    this.deps.log.info("Sowel was commanding the battery when it stopped: checking it is at rest");
  }

  /** `readAt`: when the read was sent (`performance.now()`), not when it answered. */
  onReport(control: ControlState, readAt: number): void {
    this.limits = control.bounds ?? this.limits;
    this.last = { control, readAt };
    const goal = this.goal;
    // Calibrating, the battery ignores setpoints: nothing it shows means anything.
    if (!goal || !this.isSettled() || control.setpoint === null || control.calibrating) return;
    if (goal.setpoint === "rest") this.checkRest(goal, control);
    else this.checkSetpoint(goal, clamp(goal.setpoint, this.limits!), control);
  }

  /**
   * Puts the battery at rest if it was commanded. Sowel gives all its plugins
   * 4 s to stop, one after the other: one write, no check. What the memory
   * says is checked at the next start.
   */
  async stop(): Promise<void> {
    if (this.closed) return;
    const commanding = this.goal !== null;
    this.close("The Zendure plugin is stopping");
    await this.pumping;
    if (!commanding) return;
    // The write cut short may have reached the battery: the rest must be the
    // last word, so it waits its turn like any other.
    await sleep(this.lastWriteAt + WRITE_GAP_MS - now());
    try {
      await this.deps.send(REST, new AbortController().signal);
      this.deps.log.info("Battery put at rest");
    } catch (err) {
      this.deps.log.error({ err }, "Could not put the battery at rest: it keeps its last setpoint");
    }
  }

  /** Another battery answers at the address: nothing more is said to this one. */
  abandon(): void {
    const commanding = this.goal !== null;
    this.close("Another battery answers at this address");
    if (!commanding) return;
    this.deps.remember(false);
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
   */
  private checkRest(goal: Goal, control: ControlState): void {
    if (goal.seen) {
      this.deps.log.info("Battery at rest, no longer commanded by Sowel");
      this.finish();
    } else if (isAtRest(control)) {
      goal.seen = true;
      this.retry(goal, REST);
    } else if (goal.accepted >= MAX_WRITES || goal.tries >= MAX_REST_TRIES) {
      this.deps.log.warn(
        { setpoint: control.setpoint },
        "The battery does not stay at rest: something else commands it, Sowel leaves it alone",
      );
      this.finish();
    } else {
      this.retry(goal, REST);
    }
  }

  private checkSetpoint(goal: Goal, expected: number, control: ControlState): void {
    if (holds(control, expected)) {
      goal.seen = true;
      goal.stale = false;
      this.napWhenIdle(goal, control);
      return;
    }
    // Full, it closes the charge by itself; empty, the discharge.
    const closed = expected > 0 ? "full" : expected < 0 ? "empty" : null;
    if (goal.stale || (closed && control.atLimit === closed)) return;
    if (!goal.seen && goal.accepted < MAX_WRITES) {
      this.deps.log.debug({ setpoint: control.setpoint, expected }, "Setpoint lost, written again");
      this.retry(goal, setpointWrite(expected));
      return;
    }
    if (!goal.seen) {
      this.yield(control);
      return;
    }
    // It held the setpoint, then took another value: someone else wrote it, or
    // the battery restarted. The next order takes it back, once.
    goal.stale = true;
    const at = now();
    this.overrides = [...this.overrides.filter((t) => at - t < OVERRIDE_WINDOW_MS), at];
    if (this.overrides.length >= MAX_OVERRIDES) this.yield(control);
    else {
      this.deps.log.warn(
        { setpoint: control.setpoint, expected },
        "The battery left the setpoint of Sowel by itself",
      );
    }
  }

  /** Writing it back each time would make the power jump between two controllers. */
  private yield(control: ControlState): void {
    this.deps.log.warn({ setpoint: control.setpoint }, YIELDED);
    this.yieldedUntil = now() + YIELD_MS;
    this.finish();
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
    this.deps.remember(false);
  }

  /** The last report was read long enough after the last write, and none is on its way. */
  private isSettled(): boolean {
    return !this.pumping && !!this.last && this.last.readAt >= this.lastWriteAt + SETTLE_MS;
  }

  private dropQueued(): void {
    this.queued?.resolve();
    this.queued = null;
  }

  /** A write nobody waits for. Its failure is seen in the next report. */
  private retry(goal: Goal, write: PowerWrite): void {
    this.enqueue(goal, write).catch((err: unknown) => {
      this.deps.log.warn({ err }, "Could not write to the battery");
    });
  }

  private enqueue(goal: Goal, write: PowerWrite): Promise<void> {
    this.dropQueued(); // Not sent yet: the newest value wins.
    const pending = new Promise<void>((resolve, reject) => {
      this.queued = { goal, write, resolve, reject };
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
      const { goal, write, resolve, reject } = this.queued;
      this.queued = null;
      goal.tries += 1;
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
