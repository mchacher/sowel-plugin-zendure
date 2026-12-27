/**
 * Sowel plugin: Zendure (local)
 *
 * Reads a Zendure SolarFlow battery over its local HTTP API and publishes it as
 * a home battery (core spec 258).
 *
 * This is the skeleton: it starts, stops and reports its status. Reading the
 * battery arrives with spec 001.
 */

import type {
  Device,
  IntegrationPlugin,
  IntegrationSettingDef,
  IntegrationStatus,
  PluginDeps,
} from "./sowel-api.js";

export const INTEGRATION_ID = "zendure";

class ZendurePlugin implements IntegrationPlugin {
  readonly id = INTEGRATION_ID;
  readonly name = "Zendure (local)";
  readonly description = "Zendure SolarFlow home battery over its local HTTP API, read-only";
  readonly icon = "BatteryCharging";
  readonly apiVersion = 2;

  constructor(private readonly deps: PluginDeps) {}

  /** No battery can be declared yet: the settings arrive with spec 001. */
  getStatus(): IntegrationStatus {
    return "not_configured";
  }

  getStatusDetail(): string | null {
    return null;
  }

  isConfigured(): boolean {
    return false;
  }

  getSettingsSchema(): IntegrationSettingDef[] {
    return [];
  }

  async start(): Promise<void> {
    this.deps.logger.info("Zendure plugin started (no battery yet)");
  }

  async stop(): Promise<void> {
    this.deps.logger.info("Zendure plugin stopped");
  }

  async executeOrder(_device: Device, orderKey: string): Promise<void> {
    throw new Error(`A Zendure battery takes no order from Sowel (${orderKey})`);
  }

  async refresh(): Promise<void> {}

  getPollingInfo(): null {
    return null;
  }
}

export function createPlugin(deps: PluginDeps): IntegrationPlugin {
  return new ZendurePlugin(deps);
}
