/**
 * Sowel plugin: Zendure (local)
 *
 * Reads a Zendure SolarFlow battery over its local HTTP API and publishes it as
 * a device that fits Sowel's `home_battery` type (core spec 258). Read-only:
 * the battery is regulated by Zendure's own HEMS, and a second controller
 * would fight it.
 */

import { BatterySession, explainFailure, INTEGRATION_ID } from "./battery-session.js";
import { readReport, type ReadReport } from "./client.js";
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
  readonly description = "Zendure SolarFlow home battery over its local HTTP API, read-only";
  readonly icon = "BatteryCharging";
  readonly apiVersion = 2;

  private readonly deps: PluginDeps;
  private session: BatterySession | null = null;
  private host = "";
  private intervalMs = 0;

  constructor(
    deps: PluginDeps,
    private readonly read: ReadReport,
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
    if (!this.session || this.session.isOnline()) return null;
    const failure = this.session.lastFailure();
    return failure && explainFailure(failure, this.host);
  }

  isConfigured(): boolean {
    return readConfig(this.deps.settingsManager) !== null;
  }

  getSettingsSchema(): IntegrationSettingDef[] {
    return SETTINGS_SCHEMA;
  }

  /** Returns at once: a battery that is off must not hold Sowel's startup. */
  async start(): Promise<void> {
    this.stopSession();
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
    this.session = new BatterySession(this.deps, config, this.read);
    this.session.start();
    logger.info({ host: config.host, pollIntervalMs: config.pollIntervalMs }, "Plugin started");
  }

  async stop(): Promise<void> {
    this.stopSession();
    this.deps.logger.info("Plugin stopped");
  }

  async executeOrder(_device: Device, orderKey: string): Promise<void> {
    throw new Error(`A Zendure battery takes no order from Sowel (${orderKey})`);
  }

  async refresh(): Promise<void> {
    if (!this.session) throw new Error("The Zendure plugin is not running");
    try {
      await this.session.poll();
    } catch (err) {
      throw new Error(
        explainFailure(err instanceof Error ? err : new Error(String(err)), this.host),
        { cause: err },
      );
    }
  }

  getPollingInfo(): { lastPollAt: string; intervalMs: number } | null {
    const at = this.session?.lastPoll();
    return at ? { lastPollAt: new Date(at).toISOString(), intervalMs: this.intervalMs } : null;
  }

  private stopSession(): void {
    this.session?.stop();
    this.session = null;
  }
}

export function createPlugin(deps: PluginDeps, read: ReadReport = readReport): IntegrationPlugin {
  return new ZendurePlugin(deps, read);
}
