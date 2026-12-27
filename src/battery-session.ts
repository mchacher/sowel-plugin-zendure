/**
 * One battery: the poll loop, its device in Sowel, and online / offline
 * (spec 001 FR4, FR5). Never throws from a timer.
 */

import { BatteryReadError, type ReadReport } from "./client.js";
import { SETTINGS_PREFIX, type BatteryConfig } from "./config.js";
import { DATA, describeModel, parseReport, ReportError, type BatteryReport } from "./report.js";
import type { Logger, PluginDeps } from "./sowel-api.js";

export const INTEGRATION_ID = "zendure";

/**
 * The first read that fails this long after the last good one declares the
 * battery offline. This device's Wi-Fi drops a request now and then: one lost
 * read is nothing.
 */
export const OFFLINE_AFTER_MS = 60_000;

const LAST_SERIAL_KEY = `${SETTINGS_PREFIX}last_serial`;

export class BatterySession {
  private readonly log: Logger;
  private readonly abort = new AbortController();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<void> | null = null;

  private serial: string | null = null;
  private online = false;
  private failure: Error | null = null;
  /** The last usable report, or the start: a battery never heard goes offline too. */
  private lastGoodAt = Date.now();
  private solarWarned = false;
  private lastPollAt: number | null = null;

  constructor(
    private readonly deps: PluginDeps,
    private readonly config: BatteryConfig,
    private readonly read: ReadReport,
  ) {
    this.log = deps.logger;
    // Known from the last run: a battery that died while Sowel was stopped
    // must still be declared offline.
    this.lastSerial = deps.settingsManager.get(LAST_SERIAL_KEY) || null;
  }

  private lastSerial: string | null;

  start(): void {
    void this.loop();
  }

  /** The device goes offline: nobody reads it any more, its last power must not stand. */
  stop(): void {
    this.abort.abort();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.markOffline();
  }

  isOnline(): boolean {
    return this.online;
  }

  lastFailure(): Error | null {
    return this.failure;
  }

  lastPoll(): number | null {
    return this.lastPollAt;
  }

  /** One read now, shared with the one already running. Rejects when it fails. */
  poll(): Promise<void> {
    this.inFlight ??= this.pollOnce().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async loop(): Promise<void> {
    try {
      await this.poll();
    } catch {
      // Counted and logged in pollOnce.
    }
    if (this.abort.signal.aborted) return;
    this.timer = setTimeout(() => void this.loop(), this.config.pollIntervalMs);
  }

  private async pollOnce(): Promise<void> {
    let report: BatteryReport;
    try {
      const payload = await this.read(this.config, this.abort.signal);
      if (this.abort.signal.aborted) return;
      report = parseReport(payload);
    } catch (err) {
      if (this.abort.signal.aborted) return;
      this.onFailure(err instanceof Error ? err : new Error(String(err)));
      throw err;
    } finally {
      this.lastPollAt = Date.now();
    }
    this.failure = null;
    this.lastGoodAt = Date.now();
    try {
      this.publish(report);
    } catch (err) {
      // Sowel's side failed, not the battery: its status does not change.
      this.log.error({ err }, "Could not publish the battery's readings");
      throw err;
    }
  }

  private publish(report: BatteryReport): void {
    const id = sourceId(report.serial);
    const { deviceManager } = this.deps;
    if (report.serial !== this.serial) this.adopt(report);
    // At every read: it is idempotent, and a device deleted in Sowel comes back.
    deviceManager.upsertFromDiscovery(INTEGRATION_ID, INTEGRATION_ID, {
      friendlyName: id,
      ieeeAddress: report.serial,
      manufacturer: "Zendure",
      model: describeModel(report.product).name,
      // Not "battery": that is a device whose cell someone replaces.
      powerSource: "mains",
      data: DATA,
      orders: [],
    });
    deviceManager.updateDeviceData(INTEGRATION_ID, id, report.readings);
    if (report.ownSolarW > 0 && !this.solarWarned) {
      this.solarWarned = true;
      this.log.warn(
        { ownSolarW: report.ownSolarW },
        "Panels plugged into the battery are not published as solar production",
      );
    }
    if (!this.online) {
      this.online = true;
      deviceManager.updateDeviceStatus(INTEGRATION_ID, id, "online");
      this.log.info({ model: describeModel(report.product).name }, "Battery online");
    }
  }

  /** First report, or another battery now answers at this address. */
  private adopt(report: BatteryReport): void {
    if (this.lastSerial && this.lastSerial !== report.serial) {
      this.log.warn("Another battery answers at this address: the previous one goes offline");
      this.markOffline();
    }
    this.serial = report.serial;
    if (this.lastSerial !== report.serial) {
      this.lastSerial = report.serial;
      this.deps.settingsManager.set(LAST_SERIAL_KEY, report.serial);
    }
    if (!describeModel(report.product).verified) {
      this.log.warn(
        { product: report.product },
        "This model was never checked with this plugin: compare its power with the Zendure app",
      );
    }
  }

  private onFailure(err: Error): void {
    this.failure = err;
    this.log.debug({ host: this.config.host, reason: err.message }, "Battery read failed");
    if (Date.now() - this.lastGoodAt >= OFFLINE_AFTER_MS) this.markOffline(err);
  }

  private markOffline(reason?: Error): void {
    const wasOnline = this.online;
    this.online = false;
    if (!this.lastSerial) return;
    try {
      // Idempotent in the core.
      this.deps.deviceManager.updateDeviceStatus(
        INTEGRATION_ID,
        sourceId(this.lastSerial),
        "offline",
      );
    } catch (err) {
      this.log.error({ err }, "Could not mark the battery offline");
    }
    if (wasOnline && reason) {
      this.log.warn({ host: this.config.host, reason: reason.message }, "Battery offline");
    }
  }
}

export function sourceId(serial: string): string {
  return `Zendure ${serial}`;
}

/** What to show under the status in the integration panel: the cause, then what to check. */
export function explainFailure(err: Error, host: string): string {
  if (err instanceof ReportError) {
    return err.kind === "meter"
      ? `${host} is a Zendure meter. Enter the address of the battery.`
      : `${host} answers, but not like a Zendure battery: ${err.message}.`;
  }
  const checkApi =
    "Check the address, and that the local API is on: in the Zendure app, add HEMS, then close the app.";
  if (err instanceof BatteryReadError) {
    switch (err.kind) {
      case "timeout":
      case "unreachable":
        return `The battery does not answer at ${host} (${err.message}). ${checkApi}`;
      case "refused":
        return `${host} refuses the connection. ${checkApi}`;
      default:
        return `${host} answers, but not like a Zendure battery: ${err.message}.`;
    }
  }
  return `Reading the battery failed: ${err.message}`;
}
