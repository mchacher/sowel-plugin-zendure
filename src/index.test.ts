import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OFFLINE_AFTER_MS } from "./battery-session.js";
import { BatteryRequestError } from "./client.js";
import { fakeDeps, report } from "./fakes.testing.js";
import { createPlugin } from "./index.js";
import { DATA } from "./report.js";

const ID = "Zendure TEST2400ACPLUS1";
const HOST = { host: "192.168.1.60" };
const timeout = () => new BatteryRequestError("timeout", "No answer within 8 s");

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup(settings: Record<string, string> = HOST) {
  const fakes = fakeDeps(settings);
  const read = vi.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue(report());
  const write = vi.fn<(...args: unknown[]) => Promise<void>>();
  const plugin = createPlugin(fakes.deps, read, write);
  const statuses = () => fakes.deviceManager.updateDeviceStatus.mock.calls.map((c) => c.slice(1));
  return { ...fakes, read, write, plugin, statuses };
}

/** Lets the pending read settle, then moves the clock. */
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("start", () => {
  it("waits for an address", async () => {
    const { plugin, read } = setup({});
    await plugin.start();
    await advance(60_000);
    expect(plugin.getStatus()).toBe("not_configured");
    expect(plugin.isConfigured()).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });

  it("says when the address is not one", async () => {
    const { plugin, read } = setup({ host: "a b" });
    await plugin.start();
    await advance(60_000);
    expect(plugin.getStatus()).toBe("error");
    expect(plugin.getStatusDetail()).toMatch(/not valid/);
    expect(read).not.toHaveBeenCalled();
  });

  it("does not wait for the battery", async () => {
    const { plugin, read } = setup();
    read.mockReturnValue(new Promise(() => {}));
    await plugin.start();
    expect(plugin.getStatus()).toBe("disconnected");
  });

  it("started twice, keeps one poll loop", async () => {
    const { plugin, read } = setup();
    await plugin.start();
    await plugin.start();
    await advance(0);
    read.mockClear();
    await advance(30_000);
    expect(read).toHaveBeenCalledTimes(3);
  });
});

describe("polling", () => {
  it("declares the battery and publishes at every read, even unchanged", async () => {
    const { plugin, deviceManager, statuses, store } = setup();
    await plugin.start();
    await advance(30_000);
    expect(deviceManager.upsertFromDiscovery).toHaveBeenLastCalledWith(
      "zendure",
      "zendure",
      expect.objectContaining({
        friendlyName: ID,
        model: "SolarFlow 2400 AC+",
        data: DATA,
        orders: [],
      }),
    );
    expect(deviceManager.updateDeviceData).toHaveBeenCalledTimes(4);
    expect(deviceManager.updateDeviceData).toHaveBeenLastCalledWith(
      "zendure",
      ID,
      expect.objectContaining({ battery_power: -800, battery_level: 15 }),
    );
    expect(statuses()).toEqual([[ID, "online"]]);
    expect(plugin.getStatus()).toBe("connected");
    expect(plugin.getStatusDetail()).toBeNull();
    expect(plugin.getPollingInfo()?.intervalMs).toBe(10_000);
    expect(store.get("integration.zendure.last_serial")).toBe("TEST2400ACPLUS1");
  });

  it("rides out a short silence, then declares the battery offline once", async () => {
    const { plugin, read, statuses, logger, deviceManager } = setup();
    await plugin.start();
    await advance(0);
    deviceManager.updateDeviceData.mockClear();
    read.mockRejectedValue(timeout());
    await advance(OFFLINE_AFTER_MS - 1);
    expect(plugin.getStatus()).toBe("connected");
    await advance(1);
    expect(plugin.getStatus()).toBe("disconnected");
    await advance(60_000);
    // An old power is never repeated.
    expect(deviceManager.updateDeviceData).not.toHaveBeenCalled();
    expect(plugin.getStatus()).toBe("disconnected");
    expect(plugin.getStatusDetail()).toMatch(/192\.168\.1\.60.*add HEMS/);
    expect(statuses()).toContainEqual([ID, "offline"]);
    expect(logger.warn).toHaveBeenCalledTimes(1);

    read.mockResolvedValue(report());
    await advance(10_000);
    expect(plugin.getStatus()).toBe("connected");
    expect(statuses().at(-1)).toEqual([ID, "online"]);
  });

  it("restarts the count at each good read", async () => {
    const { plugin, read, statuses } = setup();
    await plugin.start();
    await advance(0);
    for (let i = 0; i < 10; i++) {
      read.mockRejectedValueOnce(timeout()).mockRejectedValueOnce(timeout());
      await advance(30_000);
    }
    expect(statuses()).toEqual([[ID, "online"]]);
  });

  it("counts a report without power as no answer", async () => {
    const { plugin, read, deviceManager, statuses } = setup();
    await plugin.start();
    await advance(0);
    deviceManager.updateDeviceData.mockClear();
    read.mockResolvedValue(report({ gridInputPower: undefined }));
    await advance(OFFLINE_AFTER_MS + 20_000);
    expect(deviceManager.updateDeviceData).not.toHaveBeenCalled();
    expect(statuses().at(-1)).toEqual([ID, "offline"]);
    expect(plugin.getStatus()).toBe("error");
  });

  it("declares offline a battery it knew, dead since before Sowel started", async () => {
    const { plugin, read, statuses } = setup({ ...HOST, last_serial: "OLD" });
    read.mockRejectedValue(timeout());
    await plugin.start();
    await advance(OFFLINE_AFTER_MS + 20_000);
    expect(statuses()).toContainEqual(["Zendure OLD", "offline"]);
  });

  it("follows a replaced battery", async () => {
    const { plugin, read, statuses, deviceManager } = setup();
    await plugin.start();
    await advance(0);
    read.mockResolvedValue({ ...report(), sn: "NEW" });
    await advance(10_000);
    expect(deviceManager.updateDeviceData.mock.calls.map((c) => c[1])).toEqual([ID, "Zendure NEW"]);
    expect(deviceManager.upsertFromDiscovery.mock.calls.map((c) => c[2].friendlyName)).toEqual([
      ID,
      "Zendure NEW",
    ]);
    expect(statuses()).toEqual([
      [ID, "online"],
      [ID, "offline"],
      ["Zendure NEW", "online"],
    ]);
  });

  it("brings back a device deleted in Sowel", async () => {
    const { plugin, deviceManager } = setup();
    // Like the core: a reading for an unknown device is dropped without a word.
    const known = new Set<string>();
    const stored = vi.fn();
    deviceManager.upsertFromDiscovery.mockImplementation((_i, _s, d) => known.add(d.friendlyName));
    deviceManager.updateDeviceData.mockImplementation((_i, id) => known.has(id) && stored());
    await plugin.start();
    await advance(0);
    known.clear();
    stored.mockClear();
    await advance(10_000);
    expect(stored).toHaveBeenCalledTimes(1);
  });

  it("warns about panels that wake up after the start", async () => {
    const { plugin, read, logger } = setup();
    await plugin.start();
    await advance(0);
    read.mockResolvedValue(report({ solarInputPower: 600 }));
    await advance(30_000);
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      { ownSolarW: 600 },
      expect.stringMatching(/not published/),
    );
  });

  it("points at the meter when the address is the meter's", async () => {
    const { plugin, read } = setup();
    read.mockResolvedValue({ deviceId: "x", total_power: 1 });
    await plugin.start();
    await advance(0);
    expect(plugin.getStatus()).toBe("error");
    expect(plugin.getStatusDetail()).toMatch(/meter/);
  });

  it("survives Sowel refusing the readings", async () => {
    const { plugin, deviceManager, logger, read } = setup();
    deviceManager.updateDeviceData.mockImplementationOnce(() => {
      throw new Error("db locked");
    });
    await plugin.start();
    await advance(10_000);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
    expect(plugin.getStatus()).toBe("connected");
  });

  it.each([
    ["solarFlow2400Pro", {}, /never checked/],
    ["solarFlow2400AC+", { solarInputPower: 300 }, /not published/],
  ])("warns once on %s %j", async (product, props, message) => {
    const { plugin, read, logger } = setup();
    read.mockResolvedValue({ ...report(props), product });
    await plugin.start();
    await advance(30_000);
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.stringMatching(message),
    );
  });
});

describe("stop, refresh, orders", () => {
  it("stops reading and leaves the battery offline", async () => {
    const { plugin, read, statuses } = setup();
    await plugin.start();
    await advance(0);
    await plugin.stop();
    read.mockClear();
    await advance(60_000);
    expect(read).not.toHaveBeenCalled();
    expect(statuses().at(-1)).toEqual([ID, "offline"]);
  });

  it("publishes nothing from a read that ends after the stop", async () => {
    const { plugin, read, deviceManager } = setup();
    let answer: (v: unknown) => void = () => {};
    read.mockReturnValue(new Promise((r) => (answer = r)));
    await plugin.start();
    await plugin.stop();
    answer(report());
    await advance(60_000);
    expect(deviceManager.updateDeviceData).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("refresh shares the read in flight, and tells why it failed", async () => {
    const { plugin, read } = setup();
    await expect(plugin.refresh()).rejects.toThrow(/not running/);
    await plugin.start();
    await plugin.refresh();
    expect(read).toHaveBeenCalledTimes(1);
    read.mockRejectedValue(timeout());
    await expect(plugin.refresh()).rejects.toThrow(/does not answer at 192\.168\.1\.60/);
  });

  it("takes no order as long as its owner did not allow it", async () => {
    const { plugin, write } = setup();
    await expect(
      plugin.executeOrder({ sourceDeviceId: ID }, "battery_setpoint", 500),
    ).rejects.toThrow(/not running/);
    await plugin.start();
    await advance(0);
    await expect(
      plugin.executeOrder({ sourceDeviceId: ID }, "battery_setpoint", 500),
    ).rejects.toThrow(/may not command/);
    await advance(120_000);
    await plugin.stop();
    expect(write).not.toHaveBeenCalled();
  });
});
