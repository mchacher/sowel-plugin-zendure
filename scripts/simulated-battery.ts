/**
 * A SolarFlow 2400 AC+ that exists only in memory, for the tests of this
 * plugin and the end-to-end test of Sowel's core (spec 003). It misbehaves the
 * way owners measured it: late, slow, deaf to a command that comes too soon,
 * and taken back by Zendure's HEMS when that is on.
 *
 *   node scripts/simulated-battery.ts [port]        on 127.0.0.1 only
 *
 *   GET  /properties/report   POST /properties/write    like the battery
 *   GET  /sim                 what it does, and every write it received
 *   POST /sim                 {"level": 20, "hems": -200, "offline": true, ...}
 *
 * Not in the release: the tarball only carries `dist/`.
 */

import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { pathToFileURL } from "node:url";

/** The sources of these numbers are in specs/003-battery-commands/architecture.md. */
const DROP_WITHIN_MS = 1_300;
const SHOWN_AFTER_MS = 2_200;
const START_DELAY_MS = 4_000;
const RAMP_W_PER_MS = 0.2;
const HEMS_TAKES_BACK_AFTER_MS = 12_000;
const STEP_MS = 100;

const POWER_KEYS = ["acMode", "inputLimit", "outputLimit", "smartMode"] as const;
type PowerKey = (typeof POWER_KEYS)[number];
type Power = Record<PowerKey, number>;

export interface SimSettings {
  sn: string;
  /** Percent. */
  level: number;
  capacityWh: number;
  minLevel: number;
  maxLevel: number;
  chargeMaxLimit: number;
  inverseMaxPower: number;
  calibrating: boolean;
  /** Answers every write with 200 and applies none, without a word. */
  deaf: boolean;
  /** Watts Zendure's HEMS wants, positive to charge; null when it is off. */
  hems: number | null;
  /** It writes every 12 s whatever happens, or 12 s after each command. Nobody measured which. */
  hemsFixedRhythm: boolean;
  /** No answer at all. */
  offline: boolean;
  /** HTTP status given to each write, 200 when it is accepted. */
  writeStatus: number;
}

export interface SimWrite {
  at: number;
  properties: Record<string, unknown>;
  dropped: boolean;
}

export class SimulatedBattery {
  readonly settings: SimSettings = {
    sn: "SIMULATED2400ACPLUS",
    level: 60,
    capacityWh: 2_400,
    minLevel: 10,
    maxLevel: 100,
    chargeMaxLimit: 2_400,
    inverseMaxPower: 900,
    calibrating: false,
    deaf: false,
    hems: null,
    hemsFixedRhythm: false,
    offline: false,
    writeStatus: 200,
  };
  readonly writes: SimWrite[] = [];
  /** Watts at its plug, positive while charging. */
  power = 0;

  private shown: Power = { acMode: 2, inputLimit: 0, outputLimit: 0, smartMode: 0 };
  private flash: Power = { ...this.shown };
  private coming: { at: number; power: Partial<Power> }[] = [];
  private lastCommandAt = -Infinity;
  private hemsAt = 0;
  private movesAt = 0;
  private clock: number;
  private readonly now: () => number;

  constructor(settings: Partial<SimSettings> = {}, now: () => number = () => performance.now()) {
    this.now = now;
    this.clock = now();
    this.set(settings);
  }

  set(settings: Partial<SimSettings>): void {
    Object.assign(this.settings, settings);
  }

  /** The setpoint it holds: watts, positive to charge. */
  setpoint(): number {
    this.run();
    const { acMode, inputLimit, outputLimit } = this.shown;
    return acMode === 1 ? inputLimit : 0 - outputLimit;
  }

  isAwake(): boolean {
    this.run();
    return this.shown.smartMode === 1;
  }

  /** The app, or any other controller, sets a power directly: in flash, `smartMode` is 0. */
  takeOver(setpoint: number): void {
    this.run();
    this.shown = { ...limits(setpoint), smartMode: 0 };
    this.flash = { ...this.shown };
  }

  /** A power cut or a new firmware: it runs what its flash holds. */
  restart(): void {
    this.run();
    this.coming = [];
    this.shown = { ...this.flash, smartMode: 0 };
    this.power = 0;
  }

  /** The HTTP status of the answer. A dropped command is answered like any other. */
  write(body: unknown): number {
    this.run();
    const { sn, properties } = (body ?? {}) as { sn?: string; properties?: Partial<Power> };
    if (sn !== this.settings.sn || !properties) return 400;
    if (this.settings.writeStatus !== 200) return this.settings.writeStatus;
    const at = this.now();
    const dropped = at - this.lastCommandAt < DROP_WITHIN_MS;
    this.lastCommandAt = at;
    this.writes.push({ at, properties, dropped });
    if (dropped || this.settings.deaf) return 200;
    const power: Partial<Power> = {};
    for (const key of POWER_KEYS) if (properties[key] !== undefined) power[key] = properties[key];
    const { chargeMaxLimit, inverseMaxPower } = this.settings;
    if (power.inputLimit) power.inputLimit = Math.min(power.inputLimit, chargeMaxLimit);
    if (power.outputLimit) power.outputLimit = Math.min(power.outputLimit, inverseMaxPower);
    // With the flag still at 0 when it arrives, a limit also goes to the flash.
    if (this.shown.smartMode === 0) this.flash = { ...this.flash, ...power };
    this.coming.push({ at: at + SHOWN_AFTER_MS, power });
    return 200;
  }

  report(): Record<string, unknown> {
    this.run();
    const s = this.settings;
    const watts = Math.round(this.power);
    const raw = JSON.parse(
      readFileSync(
        new URL("../src/__fixtures__/2400ac-plus-discharging-200w.json", import.meta.url),
        "utf8",
      ),
    );
    return {
      ...raw,
      sn: s.sn,
      timestamp: Math.floor(Date.now() / 1000),
      properties: {
        ...raw.properties,
        ...this.shown,
        packInputPower: Math.max(0, -watts),
        outputPackPower: Math.max(0, watts),
        outputHomePower: Math.max(0, -watts),
        gridInputPower: Math.max(0, watts),
        packState: Math.sign(watts) === 0 ? 0 : watts > 0 ? 1 : 2,
        electricLevel: Math.round(s.level),
        minSoc: s.minLevel * 10,
        socSet: s.maxLevel * 10,
        socStatus: s.calibrating ? 1 : 0,
        socLimit: this.isFull() ? 1 : this.isEmpty() ? 2 : 0,
        chargeMaxLimit: s.chargeMaxLimit,
        inverseMaxPower: s.inverseMaxPower,
      },
    };
  }

  private isFull = () => this.settings.level >= this.settings.maxLevel;
  private isEmpty = () => this.settings.level <= this.settings.minLevel;

  /** Everything that happened since the last look. */
  private run(): void {
    const end = this.now();
    while (this.clock + STEP_MS <= end) {
      this.clock += STEP_MS;
      this.step();
    }
  }

  private step(): void {
    const s = this.settings;
    while (this.coming[0] && this.coming[0].at <= this.clock) {
      this.shown = { ...this.shown, ...this.coming.shift()!.power };
      if (!s.hemsFixedRhythm) this.hemsAt = this.clock + HEMS_TAKES_BACK_AFTER_MS;
    }
    if (s.hems !== null && this.clock >= this.hemsAt) {
      this.shown = { ...limits(s.hems), smartMode: 0 };
      this.flash = { ...this.shown };
      if (s.hemsFixedRhythm) this.hemsAt = this.clock + HEMS_TAKES_BACK_AFTER_MS;
    }

    const { acMode, inputLimit, outputLimit } = this.shown;
    let wanted = s.calibrating ? 500 : acMode === 1 ? inputLimit : -outputLimit;
    if ((wanted > 0 && this.isFull()) || (wanted < 0 && this.isEmpty())) wanted = 0;
    if (this.power === 0 && wanted === 0) this.movesAt = this.clock + START_DELAY_MS;
    if (wanted !== this.power && this.clock >= this.movesAt) {
      const step = RAMP_W_PER_MS * STEP_MS;
      const gap = wanted - this.power;
      this.power += Math.sign(gap) * Math.min(step, Math.abs(gap));
    }
    s.level += ((this.power * STEP_MS) / 3_600_000 / s.capacityWh) * 100;
    s.level = Math.min(100, Math.max(0, s.level));
  }
}

function limits(setpoint: number) {
  return {
    acMode: setpoint > 0 ? 1 : 2,
    inputLimit: Math.max(0, setpoint),
    outputLimit: Math.max(0, -setpoint),
  };
}

/** Serves it over HTTP. Port 0 takes a free one. */
export async function serve(battery: SimulatedBattery, port = 0): Promise<Server> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const json = (status: number, body: unknown) =>
        res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
      let body: unknown = null;
      try {
        if (chunks.length > 0) body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return json(400, {});
      }
      const route = `${req.method} ${req.url}`;
      if (req.url === "/sim") {
        if (req.method === "POST") battery.set((body ?? {}) as Partial<SimSettings>);
        const setpoint = battery.setpoint();
        const { settings, power, writes } = battery;
        return json(200, { ...settings, power, setpoint, awake: battery.isAwake(), writes });
      }
      if (battery.settings.offline) return req.socket.destroy();
      if (route === "GET /properties/report") return json(200, battery.report());
      if (route === "POST /properties/write") return json(battery.write(body), {});
      return json(404, {});
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await serve(new SimulatedBattery(), Number(process.argv[2] ?? 18_080));
  const address = server.address();
  if (typeof address === "object") console.log(`http://127.0.0.1:${address?.port}`);
}
