/** Plugin settings → one validated battery address (spec 001 FR1). */

import type { IntegrationSettingDef, SettingsManager } from "./sowel-api.js";

export const SETTINGS_PREFIX = "integration.zendure.";

const DEFAULT_POLL_S = 10;
export const MIN_POLL_S = 5;
/** Sowel needs a moving battery's power at least once a minute, a lost read included. */
export const MAX_POLL_S = 20;

export interface BatteryConfig {
  host: string;
  port: number;
  pollIntervalMs: number;
}

export const SETTINGS_SCHEMA: IntegrationSettingDef[] = [
  {
    key: "host",
    label: "Battery IP address",
    type: "text",
    required: true,
    placeholder: "192.168.1.60",
  },
  {
    key: "poll_interval",
    label: `Read every (seconds, ${MIN_POLL_S} to ${MAX_POLL_S})`,
    type: "number",
    required: false,
    defaultValue: String(DEFAULT_POLL_S),
    placeholder: String(DEFAULT_POLL_S),
  },
  {
    key: "command",
    label: "Let Sowel command the battery",
    type: "boolean",
    required: false,
    defaultValue: "false",
  },
];

/**
 * Off unless it says exactly "true". Asked each time, not kept: Sowel does not
 * restart a plugin when one of its settings is saved.
 */
export function mayCommand(settings: SettingsManager): boolean {
  return settings.get(`${SETTINGS_PREFIX}command`) === "true";
}

/** Accepts `192.168.1.60`, `host:8080` and a pasted `http://192.168.1.60/`. */
export function parseHost(raw: string): { host: string; port: number } | null {
  const bare = raw.trim().replace(/^http:\/\//i, "");
  if (!bare || /[\s/@?#]/.test(bare.replace(/\/$/, ""))) return null;
  try {
    const url = new URL(`http://${bare}`);
    return { host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port) || 80 };
  } catch {
    return null;
  }
}

/** `null`: no address yet. `"invalid"`: an address that cannot be one. */
export function readConfig(settings: SettingsManager): BatteryConfig | "invalid" | null {
  const rawHost = (settings.get(`${SETTINGS_PREFIX}host`) ?? "").trim();
  if (!rawHost) return null;
  const target = parseHost(rawHost);
  if (!target) return "invalid";

  const rawPoll = (settings.get(`${SETTINGS_PREFIX}poll_interval`) ?? "").trim();
  const poll = rawPoll === "" ? NaN : Number(rawPoll);
  const seconds = Number.isFinite(poll)
    ? Math.min(MAX_POLL_S, Math.max(MIN_POLL_S, Math.round(poll)))
    : DEFAULT_POLL_S;
  return { ...target, pollIntervalMs: seconds * 1000 };
}
