/**
 * Sowel plugin: Zendure (local)
 *
 * Reads a Zendure SolarFlow battery over its local HTTP API and publishes it as
 * a device that fits Sowel's `home_battery` type (core spec 258). It writes to
 * the battery only when Sowel sends a power setpoint, which its owner turns on
 * in Sowel (core spec 273): until then Zendure's own HEMS regulates it.
 */

import { BatterySession, explainFailure, INTEGRATION_ID } from "./battery-session.js";
import {
  BatteryRequestError,
  readReport,
  writePower,
  type ReadReport,
  type WritePower,
} from "./client.js";
import { UNRESTED } from "./commander.js";
import { readConfig, SETTINGS_SCHEMA } from "./config.js";
import { ReportError } from "./report.js";
import type {
  Device,
  IntegrationPlugin,
  IntegrationSettingDef,
  IntegrationStatus,
  PluginDeps,
} from "./sowel-api.js";

const INVALID_HOST = "The battery address is not valid. Enter its IP address, e.g. 192.168.1.60.";

class ZendurePlugin implements IntegrationPlugin {
  readonly id = INTEGRATION_ID;
  readonly name = "Zendure (local)";
  readonly description = "Zendure SolarFlow home battery over its local HTTP API";
  readonly icon = "BatteryCharging";
  readonly apiVersion = 2;

  private readonly deps: PluginDeps;
  private session: BatterySession | null = null;
  /** The rest that ends a session is on its way: no other one starts before. */
  private stopping: Promise<void> | null = null;
  private unrested = false;
  private host = "";
  private intervalMs = 0;

  constructor(
    deps: PluginDeps,
    private readonly read: ReadReport,
    private readonly write: WritePower,
  ) {
    this.deps = { ...deps, logger: deps.logger.child({ module: INTEGRATION_ID }) };
  }

  getStatus(): IntegrationStatus {
    const config = readConfig(this.deps.settingsManager);
    if (config === null) return "not_configured";
    if (config === "invalid") return "error";
    if (this.session?.isOnline()) return "connected";
    return this.session?.lastFailure() instanceof ReportError ? "error" : "disconnected";
  }

  getStatusDetail(): string | null {
    if (readConfig(this.deps.settingsManager) === "invalid") return INVALID_HOST;
    if (!this.session) return this.unrested ? UNRESTED : null;
    if (this.session.isOnline()) return this.session.warning();
    const failure = this.session.lastFailure();
    return failure && explainFailure(failure, this.host);
  }

  isConfigured(): boolean {
    return readConfig(this.deps.settingsManager) !== null;
  }

  getSettingsSchema(): IntegrationSettingDef[] {
    return SETTINGS_SCHEMA;
  }

  /**
   * Does not wait for the battery: one that is off must not hold Sowel's
   * startup. A session already running first puts its battery at rest.
   */
  async start(): Promise<void> {
    while (this.session || this.stopping) await this.stopSession();
    this.unrested = false;
    const { logger, settingsManager } = this.deps;
    const config = readConfig(settingsManager);
    if (config === null) {
      logger.info("Zendure plugin not configured (the battery's address is required)");
      return;
    }
    if (config === "invalid") {
      logger.error({}, INVALID_HOST);
      return;
    }
    this.host = config.host;
    this.intervalMs = config.pollIntervalMs;
    this.session = new BatterySession(this.deps, config, this.read, this.write);
    this.session.start();
    logger.info({ host: config.host, pollIntervalMs: config.pollIntervalMs }, "Plugin started");
  }

  async stop(): Promise<void> {
    await this.stopSession();
    this.deps.logger.info("Plugin stopped");
  }

  executeOrder(device: Device, orderKey: string, value: unknown): Promise<void> {
    return this.ask((session) => session.order(device.sourceDeviceId, orderKey, value));
  }

  refresh(): Promise<void> {
    return this.ask((session) => session.poll());
  }

  /** Rejects with a sentence for a person: its caller shows it. */
  private async ask(what: (session: BatterySession) => Promise<void>): Promise<void> {
    if (!this.session) throw new Error("The Zendure plugin is not running");
    try {
      await what(this.session);
    } catch (err) {
      if (!(err instanceof BatteryRequestError || err instanceof ReportError)) throw err;
      throw new Error(explainFailure(err, this.host), { cause: err });
    }
  }

  getPollingInfo(): { lastPollAt: string; intervalMs: number } | null {
    const at = this.session?.lastPoll();
    return at ? { lastPollAt: new Date(at).toISOString(), intervalMs: this.intervalMs } : null;
  }

  private async stopSession(): Promise<void> {
    const session = this.session;
    this.session = null;
    if (session) {
      this.stopping = session.stop().then((atRest) => {
        this.unrested = !atRest;
        this.stopping = null;
      });
    }
    await this.stopping;
  }
}

export function createPlugin(
  deps: PluginDeps,
  read: ReadReport = readReport,
  write: WritePower = writePower,
): IntegrationPlugin {
  return new ZendurePlugin(deps, read, write);
}
