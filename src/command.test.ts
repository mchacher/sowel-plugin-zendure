import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SimulatedBattery, type SimSettings } from "../scripts/simulated-battery.js";
import { BatteryRequestError, type PowerWrite } from "./client.js";
import {
  LEASE_MS,
  NAP_AFTER_MS,
  REST_RETRY_MS,
  UNRESTED,
  WRITE_GAP_MS,
  YIELD_MS,
} from "./commander.js";
import { fakeDeps } from "./fakes.testing.js";
import { createPlugin } from "./index.js";

// The whole plugin against the simulated battery, on a fake clock.

const SN = "SIMULATED2400ACPLUS";
const DEVICE = { sourceDeviceId: `Zendure ${SN}` };
const REST = { inputLimit: 0, outputLimit: 0, smartMode: 0 };
const discharge = (w: number) => ({ acMode: 2, inputLimit: 0, outputLimit: w, smartMode: 1 });
const charge = (w: number) => ({ acMode: 1, inputLimit: w, outputLimit: 0, smartMode: 1 });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Longest stop: three writes, each after the gap. */
const STOP_MS = 3 * (WRITE_GAP_MS + 1_800);
const silent = () => new BatteryRequestError("timeout", "No answer within 8 s");

function setup(sim: Partial<SimSettings> = {}, settings: Record<string, string> = {}) {
  const fakes = fakeDeps({ host: "192.168.1.60", ...settings });
  const battery = new SimulatedBattery(sim);
  /** Latency of a write; an aborted one has still reached the battery. */
  const net = { writeMs: 0 };
  const read = vi.fn(async () => {
    if (battery.settings.offline) throw silent();
    return battery.report() as unknown;
  });
  const write = vi.fn(
    async (_target: unknown, sn: string, properties: PowerWrite, signal: AbortSignal) => {
      if (battery.settings.offline) throw silent();
      const status = battery.write({ sn, properties });
      if (net.writeMs > 0) {
        await new Promise<void>((resolve, reject) => {
          setTimeout(resolve, net.writeMs);
          signal.addEventListener("abort", () =>
            reject(new BatteryRequestError("unreachable", "aborted")),
          );
        });
      }
      if (status !== 200) throw new BatteryRequestError("http", `HTTP ${status}`);
    },
  );
  const start = () => createPlugin(fakes.deps, read, write);
  const plugin = start();
  const order = (watts: unknown, on = plugin) => on.executeOrder(DEVICE, "battery_setpoint", watts);
  /** Sowel keeps asking for it. */
  const hold = async (watts: number, ms: number) => {
    const errors: string[] = [];
    for (let left = ms; left > 0; left -= 20_000) {
      order(watts).catch((err: Error) => errors.push(err.message));
      await advance(Math.min(left, 20_000));
    }
    return errors;
  };
  const written = () => battery.writes.map((w) => w.properties);
  const published = () =>
    fakes.deviceManager.updateDeviceData.mock.calls.map((c) => c[2].battery_setpoint);
  const declared = () => fakes.deviceManager.upsertFromDiscovery.mock.calls.at(-1)?.[2].orders;
  const marker = () => fakes.store.get("integration.zendure.commanding") ?? "";
  const extra = { battery, net, read, write, plugin, start, order, hold };
  return { ...fakes, ...extra, written, published, declared, marker };
}

async function running(...args: Parameters<typeof setup>) {
  const all = setup(...args);
  await all.plugin.start();
  await advance(10_000);
  return all;
}

describe("the order", () => {
  it("is declared with the battery's own ceilings, again when they change", async () => {
    const { battery, declared } = await running();
    expect(declared()).toEqual([
      {
        key: "battery_setpoint",
        type: "number",
        category: "set_battery_power",
        unit: "W",
        min: -900,
        max: 2400,
      },
    ]);
    battery.set({ inverseMaxPower: 1200 });
    await advance(10_000);
    expect(declared()[0]).toMatchObject({ min: -1200, max: 2400 });
  });

  it.each([
    [-200, discharge(200)],
    [600, charge(600)],
    [-5000, discharge(900)],
    [99_999, charge(2400)],
    [-150.4, discharge(150)],
    [7, charge(7)],
  ])("%s W is written as %j", async (watts, properties) => {
    const { order, written } = await running();
    await order(watts);
    expect(written()).toEqual([properties]);
  });

  it("is followed by the power, and by what the battery says it holds", async () => {
    const { battery, hold, published } = await running();
    await hold(-200, 15_000);
    expect(battery.power).toBe(-200);
    expect(published().at(-1)).toBe(-200);
    expect(battery.writes).toHaveLength(1);
  });

  it.each([["200"], [NaN], [Infinity], [null], [undefined], [true]])(
    "refuses %s",
    async (value) => {
      const { order, written } = await running();
      await expect(order(value)).rejects.toThrow(/number of watts/);
      expect(written()).toEqual([]);
    },
  );

  it("refuses another key and another battery", async () => {
    const { plugin } = await running();
    await expect(plugin.executeOrder(DEVICE, "min_level", 5)).rejects.toThrow(/no order/);
    await expect(
      plugin.executeOrder({ sourceDeviceId: "Zendure OLD" }, "battery_setpoint", 5),
    ).rejects.toThrow(/does not answer at the plugin's address/);
  });

  it("before the first report, waits for it, and fails with its reason", async () => {
    const { plugin, battery, order, written } = setup();
    battery.set({ offline: true });
    await plugin.start();
    await expect(order(-200)).rejects.toThrow(/does not answer at 192\.168\.1\.60/);
    battery.set({ offline: false });
    await order(-200);
    expect(written()).toEqual([discharge(200)]);
  });

  it("fails when the battery does not answer or refuses, and works again after", async () => {
    const { battery, order, written } = await running();
    battery.set({ offline: true });
    await expect(order(-200)).rejects.toThrow(/does not answer/);
    battery.set({ offline: false, writeStatus: 500 });
    const refused = expect(order(-200)).rejects.toThrow(/HTTP 500/);
    await advance(WRITE_GAP_MS);
    await refused;
    battery.set({ writeStatus: 200 });
    const accepted = order(-200);
    await advance(WRITE_GAP_MS);
    await accepted;
    expect(written()).toEqual([discharge(200)]);
  });

  it("an unchanged value fails too when the battery went silent", async () => {
    const { battery, order } = await running();
    await order(-200);
    await advance(20_000);
    battery.set({ offline: true });
    await order(-200);
    await advance(40_000);
    await expect(order(-200)).rejects.toThrow(/does not answer/);
  });

  it.each([
    ["ceiling", "inverseMaxPower"],
    ["setpoint", "outputLimit"],
  ])("is not declared, and refused, when the report gives no %s", async (_name, field) => {
    const { plugin, battery, read, order, declared } = setup();
    read.mockImplementation(async () => {
      const raw = battery.report() as { properties: Record<string, unknown> };
      return { ...raw, properties: { ...raw.properties, [field]: undefined } };
    });
    await plugin.start();
    await advance(0);
    expect(declared()).toEqual([]);
    await expect(order(-200)).rejects.toThrow(/what power it accepts/);
  });
});

describe("the pace", () => {
  it("never writes twice within the gap: the newest value wins", async () => {
    const { battery, order, written } = await running();
    const all = [order(-100)];
    await advance(500);
    all.push(order(-200), order(-300), order(400));
    await advance(5_000);
    await Promise.all(all);
    expect(written()).toEqual([discharge(100), charge(400)]);
    expect(battery.writes[1]!.at - battery.writes[0]!.at).toBeGreaterThanOrEqual(WRITE_GAP_MS);
    expect(battery.writes.some((w) => w.dropped)).toBe(false);
  });

  it("counts the gap from the end of a slow write", async () => {
    const { net, battery, order } = await running();
    net.writeMs = 3_000;
    const all = [order(-100)];
    await advance(1_000);
    all.push(order(-200));
    await advance(10_000);
    await Promise.all(all);
    expect(battery.writes[1]!.at - battery.writes[0]!.at).toBeGreaterThanOrEqual(5_000);
  });

  it("the same value asked while its write is on its way is one write", async () => {
    const { net, order, written } = await running();
    net.writeMs = 1_000;
    const all = [order(-100), order(-100)];
    await advance(5_000);
    await Promise.all(all);
    expect(written()).toEqual([discharge(100)]);
  });

  it("writes nothing for a value the battery already holds", async () => {
    const { battery, hold, written } = await running();
    battery.takeOver(-200);
    await advance(10_000);
    await hold(-200, 5 * 60_000);
    expect(written()).toEqual([]);
    expect(battery.setpoint()).toBe(-200);
  });

  it("reads every 2 to 3 s while a setpoint is followed, then as before", async () => {
    const { read, hold } = await running();
    read.mockClear();
    await hold(-200, 30_000);
    expect(read.mock.calls.length).toBeGreaterThanOrEqual(10);
    await advance(2 * LEASE_MS);
    read.mockClear();
    await advance(30_000);
    expect(read).toHaveBeenCalledTimes(3);
  });
});

describe("the lease", () => {
  it("lives as long as it is renewed", async () => {
    const { battery, hold, written } = await running();
    await hold(-200, 10 * 60_000);
    expect(written()).toEqual([discharge(200)]);
    expect(battery.power).toBe(-200);
  });

  it("ends 60 s after the last order: the rest, in RAM then in flash, and nothing more", async () => {
    const { battery, order, written, marker } = await running();
    await order(-200);
    expect(marker()).toBe(SN);
    await advance(LEASE_MS - 1);
    expect(written()).toHaveLength(1);
    await advance(20_000);
    expect(written()).toEqual([discharge(200), REST, REST]);
    expect(battery.power).toBe(0);
    expect(battery.isAwake()).toBe(false);
    expect(marker()).toBe("");
    // A power cut does not bring the setpoint of Sowel back.
    battery.restart();
    expect(battery.setpoint()).toBe(0);
    // The app is free again.
    battery.takeOver(-300);
    await advance(10 * 60_000);
    expect(written()).toHaveLength(3);
    expect(battery.setpoint()).toBe(-300);
  });

  it("ended while the battery is silent, puts it at rest when it is back", async () => {
    const { battery, order, written, marker } = await running();
    await order(-200);
    await advance(10_000);
    battery.set({ offline: true });
    await advance(5 * 60_000);
    expect(marker()).toBe(SN);
    battery.set({ offline: false });
    await advance(30_000);
    expect(written()).toEqual([discharge(200), REST, REST]);
    expect(marker()).toBe("");
  });

  it("a rest the battery lost is written again", async () => {
    const { battery, order, written } = await running();
    await order(-200);
    await advance(LEASE_MS - 1_000);
    // Another tool speaks one second before: the battery drops the rest.
    battery.write({ sn: SN, properties: { smartMode: 1 } });
    await advance(20_000);
    expect(battery.writes.filter((w) => w.dropped)).toMatchObject([{ properties: REST }]);
    expect(written().slice(-3)).toEqual([REST, REST, REST]);
    expect(battery.setpoint()).toBe(0);
  });

  it("never gives up on its own setpoint, whether the rest is refused or ignored", async () => {
    for (const status of [500, 200]) {
      const { battery, order, marker, plugin } = await running();
      await order(-200);
      await advance(10_000);
      const write = vi.spyOn(battery, "write").mockReturnValue(status);
      await advance(60 * 60_000);
      expect(marker()).toBe(SN);
      // Quick at first, then once a minute.
      expect(write.mock.calls.length).toBeGreaterThan(50);
      expect(write.mock.calls.length).toBeLessThan(65);
      write.mockRestore();
      await advance(REST_RETRY_MS + 20_000);
      expect(battery.setpoint()).toBe(0);
      expect(marker()).toBe("");
      await plugin.stop();
    }
  });

  it("leaves a battery that someone else took before the rest was shown", async () => {
    const { battery, order, marker } = await running();
    await order(-200);
    await advance(LEASE_MS - 1_000);
    const write = vi.spyOn(battery, "write").mockReturnValue(200);
    battery.takeOver(-300);
    await advance(10 * 60_000);
    expect(write).toHaveBeenCalledTimes(3);
    expect(marker()).toBe("");
  });

  it("the rest that protects from a power cut is written again when it fails", async () => {
    const { battery, order, written } = await running();
    await order(-200);
    await advance(LEASE_MS + 1_000);
    expect(written()).toEqual([discharge(200), REST]);
    battery.set({ writeStatus: 500 });
    await advance(8_000);
    battery.set({ writeStatus: 200 });
    await advance(REST_RETRY_MS + 20_000);
    battery.restart();
    expect(battery.setpoint()).toBe(0);
  });

  it("a 0 is a rest that lasts: after 15 minutes the battery may sleep, and it wakes up", async () => {
    const { battery, hold, written } = await running();
    await hold(-200, 20_000);
    await hold(0, NAP_AFTER_MS + 60_000);
    expect(written()).toEqual([discharge(200), { ...REST, smartMode: 1 }, REST]);
    expect(battery.isAwake()).toBe(false);
    await hold(0, 20 * 60_000);
    expect(written()).toHaveLength(3);
    await hold(-300, 20_000);
    expect(battery.power).toBe(-300);
  });
});

describe("another controller", () => {
  it("wins after two attempts, is tried again every 5 minutes, and told", async () => {
    const { battery, hold, plugin, published, marker, written } = await running();
    battery.set({ hems: -500 });
    const errors = await hold(-200, 2 * 60_000);
    expect(errors.at(-1)).toMatch(/Add to HEMS/);
    expect(plugin.getStatus()).toBe("connected");
    expect(plugin.getStatusDetail()).toMatch(/Add to HEMS/);
    expect(published().at(-1)).toBe(-500);
    expect(marker()).toBe("");
    // The value that is not Sowel's stays, instead of a square wave.
    expect(written()).toEqual([discharge(200), discharge(200), REST, REST]);
    const hour = await hold(-200, 60 * 60_000);
    expect(hour.length).toBeGreaterThan(100);
    expect(written().length).toBeLessThanOrEqual(4 + 3 * (60 / (YIELD_MS / 60_000)));
    // HEMS switched off for the battery: Sowel has it back.
    battery.set({ hems: null });
    await hold(-200, YIELD_MS + 60_000);
    expect(battery.setpoint()).toBe(-200);
    expect(plugin.getStatusDetail()).toBeNull();
  });

  it("is seen as well when the setpoint keeps changing", async () => {
    for (const [every, hemsFixedRhythm] of [
      [3_000, true],
      [5_000, true],
      [8_000, true],
      [13_000, true],
      [13_000, false],
    ] as const) {
      const { battery, order, plugin, written } = await running();
      battery.set({ hems: 500, hemsFixedRhythm });
      const errors: Error[] = [];
      for (let t = 0; t < 10 * 60_000; t += every) {
        order(t % (2 * every) === 0 ? -200 : -210).catch((err: Error) => errors.push(err));
        await advance(every);
      }
      expect(errors.length).toBeGreaterThan(300_000 / every);
      expect(written().length).toBeLessThan(60);
      await plugin.stop();
    }
  });

  it("seen while a write is on its way, never leaves the battery on that write", async () => {
    let refused = 0;
    for (let at = 0; at <= 6_000; at += 250) {
      const { battery, order, plugin } = await running();
      const ask = (w: number) => void order(w).catch(() => (refused += 1));
      ask(-200);
      await advance(8_000);
      battery.takeOver(500);
      await advance(8_000);
      ask(-210);
      await advance(8_000);
      // The second takeover, at any moment around a new setpoint.
      setTimeout(() => battery.takeOver(500), at);
      setTimeout(() => ask(-220), 2_000);
      setTimeout(() => ask(-230), 4_500);
      await advance(10_000);
      // Sowel says no more.
      await advance(5 * 60_000);
      expect([0, 500]).toContain(battery.setpoint());
      await plugin.stop();
    }
    expect(refused).toBeGreaterThan(0);
  });

  it("that steps in once is corrected at the next order", async () => {
    const { battery, order, plugin, written, published } = await running();
    await order(-200);
    await advance(10_000);
    battery.takeOver(-700);
    await advance(8_000);
    expect(published().at(-1)).toBe(-700);
    expect(written()).toHaveLength(1);
    await order(-200);
    await advance(5_000);
    expect(battery.setpoint()).toBe(-200);
    expect(plugin.getStatusDetail()).toBeNull();
  });

  it("a write the battery lost is not one", async () => {
    const { battery, order, written, plugin } = await running();
    battery.write({ sn: SN, properties: { smartMode: 1 } });
    await advance(1_000);
    await order(-200);
    expect(battery.writes.at(-1)!.dropped).toBe(true);
    await advance(12_000);
    expect(written().slice(-2)).toEqual([discharge(200), discharge(200)]);
    expect(battery.setpoint()).toBe(-200);
    expect(plugin.getStatusDetail()).toBeNull();
  });

  it("a battery that restarts on an old setpoint is taken back", async () => {
    const { battery, hold } = await running();
    await hold(400, 20_000);
    await hold(-200, 20_000);
    battery.restart();
    // The first setpoint of the lease went to its flash.
    expect(battery.setpoint()).toBe(400);
    await hold(-200, 40_000);
    expect(battery.setpoint()).toBe(-200);
    // Again, on the setpoint written while it was not awake yet: still ours.
    await hold(-300, 20_000);
    battery.restart();
    expect(battery.setpoint()).toBe(-200);
    expect(await hold(-300, 40_000)).toEqual([]);
    expect(battery.setpoint()).toBe(-300);
    await advance(2 * LEASE_MS);
    expect(battery.setpoint()).toBe(0);
  });

  it("a setpoint taken and never shown ends in a rest, not on the one before", async () => {
    const { battery, order, hold, marker } = await running();
    await hold(-200, 20_000);
    const { write } = battery;
    vi.spyOn(battery, "write").mockImplementation((body) => {
      const { properties } = body as { properties: PowerWrite };
      return properties.outputLimit === 400 ? 200 : write.call(battery, body);
    });
    const errors = await hold(-400, 60_000);
    expect(errors.at(-1)).toMatch(/Add to HEMS/);
    expect(battery.setpoint()).toBe(0);
    expect(marker()).toBe("");
    await expect(order(-200)).rejects.toThrow(/tries again/);
  });
});

describe("the battery's own rules", () => {
  it.each([
    ["full", { level: 100 }, 500],
    ["empty", { level: 10 }, -500],
  ])("%s, it takes the setpoint and gives nothing", async (_name, sim, watts) => {
    const { battery, hold, written, plugin } = await running(sim);
    expect(await hold(watts, 60_000)).toEqual([]);
    expect(battery.power).toBeCloseTo(0);
    expect(written()).toHaveLength(1);
    expect(plugin.getStatusDetail()).toBeNull();
  });

  it("empty, its own small charge is left alone", async () => {
    const { battery, hold, written } = await running({ level: 10, capacityWh: Infinity });
    await hold(-200, 20_000);
    battery.takeOver(27);
    await hold(-200, 60_000);
    await hold(0, 60_000);
    expect(written()).toEqual([discharge(200), { ...REST, smartMode: 1 }]);
  });

  it("empty, a charge it lost is written again", async () => {
    const { battery, order } = await running({ level: 10 });
    battery.write({ sn: SN, properties: { smartMode: 1 } });
    await advance(1_000);
    await order(500);
    expect(battery.writes.at(-1)!.dropped).toBe(true);
    await advance(20_000);
    expect(battery.power).toBe(500);
  });

  it("calibrating, it is not fought", async () => {
    const { battery, hold, written, plugin } = await running({ calibrating: true });
    expect(await hold(-200, 60_000)).toEqual([]);
    battery.takeOver(500);
    await hold(-200, 60_000);
    expect(written()).toHaveLength(1);
    expect(plugin.getStatusDetail()).toBeNull();
    // Once it is over, the setpoint it lost is written again.
    battery.set({ calibrating: false });
    await hold(-200, 60_000);
    expect(battery.setpoint()).toBe(-200);
  });

  it("a ceiling lowered in the app is not another controller", async () => {
    const { battery, hold, plugin, written } = await running();
    await hold(-900, 20_000);
    battery.set({ inverseMaxPower: 600 });
    battery.takeOver(-600);
    expect(await hold(-900, 2 * 60_000)).toEqual([]);
    expect(written()).toEqual([discharge(900)]);
    expect(plugin.getStatusDetail()).toBeNull();
  });
});

describe("stop, restart and replacement", () => {
  it("a clean stop puts at rest the battery Sowel commands, and only that one", async () => {
    const { plugin, battery, order, written } = await running();
    await plugin.stop();
    expect(written()).toEqual([]);
    await plugin.start();
    await advance(10_000);
    await order(-200);
    const stopped = plugin.stop();
    await advance(WRITE_GAP_MS);
    await stopped;
    await advance(10_000);
    expect(written()).toEqual([discharge(200), REST]);
    expect(battery.setpoint()).toBe(0);
  });

  it("the rest is the last word on a write cut short, within 4 s", async () => {
    const { plugin, net, battery, order, written } = await running();
    net.writeMs = 5_000;
    const cut = expect(order(-200)).rejects.toThrow();
    await advance(500);
    const queued = expect(order(-300)).rejects.toThrow(/stopping/);
    net.writeMs = 0;
    const stopped = plugin.stop();
    await advance(3_000);
    await Promise.all([cut, queued, stopped]);
    await advance(60_000);
    expect(written()).toEqual([discharge(200), REST]);
    expect(battery.writes.at(-1)!.dropped).toBe(false);
    expect(battery.setpoint()).toBe(0);
  });

  it("says so when the battery cannot be put at rest, and does it at the next start", async () => {
    const { plugin, start, battery, order, logger, written, marker } = await running();
    await order(-200);
    battery.set({ offline: true });
    const stopped = plugin.stop();
    await advance(STOP_MS);
    await stopped;
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(plugin.getStatusDetail()).toBe(UNRESTED);
    expect(marker()).toBe(SN);
    battery.set({ offline: false });
    await start().start();
    await advance(20_000);
    expect(written()).toEqual([discharge(200), REST, REST]);
    expect(marker()).toBe("");
  });

  it("a rest lost on the way is sent again before the plugin stops", async () => {
    const { plugin, battery, order, written, logger } = await running();
    await order(-600);
    battery.set({ offline: true });
    const stopped = plugin.stop();
    await advance(WRITE_GAP_MS + 100);
    battery.set({ offline: false });
    await advance(WRITE_GAP_MS);
    await stopped;
    await advance(10_000);
    expect(written()).toEqual([discharge(600), REST]);
    expect(battery.setpoint()).toBe(0);
    expect(plugin.getStatusDetail()).toBeNull();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("started again while it stops, waits for the rest before anything else", async () => {
    const { plugin, battery, order, written } = await running();
    await order(-600);
    battery.set({ offline: true });
    void plugin.stop();
    await advance(500);
    battery.set({ offline: false });
    const started = plugin.start();
    await advance(WRITE_GAP_MS);
    await started;
    const next = order(-200);
    await advance(WRITE_GAP_MS);
    await next;
    expect(written()).toEqual([discharge(600), REST, discharge(200)]);
  });

  it("a stop gives up on a battery that says nothing", async () => {
    const { plugin, write, order } = await running();
    await order(-200);
    write.mockImplementation(
      (_t, _sn, _p, signal) =>
        new Promise((_, reject) => signal.addEventListener("abort", () => reject(silent()))),
    );
    let stopped = false;
    void plugin.stop().then(() => (stopped = true));
    await advance(3_900);
    expect(write).toHaveBeenCalledTimes(2); // Within the 4 s of Sowel's own stop.
    await advance(STOP_MS - 3_900);
    expect(stopped).toBe(true);
  });

  it("after a crash, puts the battery at rest once", async () => {
    const { battery, plugin, written, marker } = setup({}, { commanding: SN });
    battery.takeOver(-200);
    await plugin.start();
    await advance(30_000);
    expect(written()).toEqual([REST, REST]);
    expect(marker()).toBe("");
    battery.takeOver(-200);
    await advance(5 * 60_000);
    expect(written()).toHaveLength(2);
  });

  it("after a crash, a battery already at rest only has it written in flash", async () => {
    const { written, marker } = await running({}, { commanding: SN });
    await advance(30_000);
    expect(written()).toEqual([REST]);
    expect(marker()).toBe("");
  });

  it("restarted within the lease, a new order comes before the rest", async () => {
    const { battery, plugin, order, written } = setup({}, { commanding: SN });
    battery.takeOver(-200);
    await plugin.start();
    const first = order(-250);
    await advance(20_000);
    await first;
    expect(written()).toEqual([discharge(250)]);
  });

  it("nothing is ever written without an order", async () => {
    const { battery, plugin, written, declared } = await running();
    expect(declared()).toHaveLength(1);
    battery.takeOver(-200);
    await advance(10 * 60_000);
    await plugin.stop();
    expect(written()).toEqual([]);
  });

  it("a crash on another battery: this one is left alone, and it is said", async () => {
    const { battery, written, marker, logger } = await running({}, { commanding: "OLD" });
    battery.takeOver(-200);
    await advance(5 * 60_000);
    expect(written()).toEqual([]);
    expect(marker()).toBe("OLD");
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/check its power/));
  });

  it("nothing is said to a battery that replaces the one commanded", async () => {
    const { battery, order, written, marker, logger } = await running();
    await order(-200);
    battery.set({ sn: "NEW" });
    battery.takeOver(-100);
    await advance(5 * 60_000);
    expect(written()).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith({}, expect.stringMatching(/may keep its last/));
    await expect(order(-200)).rejects.toThrow(/does not answer at the plugin's address/);
    // The first one comes back, with its setpoint: it was not forgotten.
    battery.set({ sn: SN });
    battery.takeOver(-200);
    await advance(30_000);
    expect(battery.setpoint()).toBe(0);
    expect(marker()).toBe("");
  });

  it.each([
    ["a crash", true],
    ["two setpoints", false],
  ])("a battery that ignores the writes after %s still goes to rest", async (_name, crashed) => {
    const { battery, plugin, order, hold, marker } = setup({}, crashed ? { commanding: SN } : {});
    if (crashed) battery.takeOver(-600);
    await plugin.start();
    if (!crashed) {
      await advance(10_000);
      await hold(-100, 15_000);
      await hold(-600, 15_000);
    }
    battery.set({ deaf: true });
    for (const watts of [-300, -310, -320, -330, -340]) {
      order(watts).catch(() => {});
      await advance(WRITE_GAP_MS + 100);
    }
    await advance(3 * 60_000);
    expect(battery.setpoint()).toBe(-600);
    battery.set({ deaf: false });
    await advance(2 * 60_000);
    expect(battery.setpoint()).toBe(0);
    expect(marker()).toBe("");
  });

  it("a report read before a write and received after it changes nothing", async () => {
    const { battery, read, order, written, plugin } = await running();
    await order(-200);
    await advance(6_000);
    let answer = () => {};
    read.mockImplementationOnce(() => {
      const old = battery.report();
      return new Promise((resolve) => (answer = () => resolve(old)));
    });
    await advance(3_000);
    await order(-400);
    await advance(5_000);
    answer();
    await advance(10_000);
    expect(written()).toEqual([discharge(200), discharge(400)]);
    expect(battery.setpoint()).toBe(-400);
    expect(plugin.getStatusDetail()).toBeNull();
  });

  it("a setting that cannot be saved does not stop the command", async () => {
    const { deps, order, written, logger } = await running();
    deps.settingsManager.set = () => {
      throw new Error("db locked");
    };
    await order(-200);
    expect(written()).toEqual([discharge(200)]);
    expect(logger.error).toHaveBeenCalled();
  });
});

/**
 * Every fault of this module came from an order of events nobody thought of.
 * Whatever happens, once Sowel is silent and the battery answers, it is at rest
 * or on a power someone else gave it.
 */
it("never leaves the battery on a setpoint of Sowel, whatever happens before", async () => {
  const WAITS = [100, 700, 1_900, 2_600, 5_000, 15_000, 40_000];
  for (let seed = 1; seed <= 150; seed++) {
    let state = seed * 7919;
    const pick = (n: number) => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return (state >> 8) % n;
    };
    const { battery, net, order, start, plugin } = await running({ capacityWh: 1e7 });
    let current = plugin;
    const events: Record<number, () => unknown> = {
      0: () => battery.takeOver(500 + pick(5) * 100),
      1: () => battery.restart(),
      2: () => battery.set({ offline: !battery.settings.offline }),
      3: () => battery.set({ writeStatus: pick(2) ? 500 : 200 }),
      4: () => (net.writeMs = pick(3) * 1_500),
      5: async () => {
        const stopped = current.stop();
        await advance(STOP_MS);
        await stopped;
        await (current = start()).start();
      },
      6: () => battery.set({ deaf: !battery.settings.deaf }),
      7: () => battery.set({ sn: battery.settings.sn === SN ? "OTHER" : SN }),
    };
    for (let i = 0; i < 40; i++) {
      const event = events[pick(14)];
      if (event) await event();
      else order(pick(6) ? pick(40) * -10 : pick(40) * 10, current).catch(() => {});
      await advance(WAITS[pick(WAITS.length)]!);
    }
    battery.set({ offline: false, writeStatus: 200, deaf: false, sn: SN });
    net.writeMs = 0;
    await advance(6 * 60_000);

    const held = battery.setpoint();
    expect(held === 0 || held >= 500, `seed ${seed}: left on ${held} W`).toBe(true);
    expect(battery.writes.some((w) => w.dropped)).toBe(false);
    const stopped = current.stop();
    await advance(STOP_MS);
    await stopped;
  }
}, 30_000);
