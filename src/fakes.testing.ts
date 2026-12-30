import { readFileSync } from "node:fs";
import { vi } from "vitest";
import type { PluginDeps } from "./sowel-api.js";

export interface RawReport {
  sn: string;
  product: string;
  properties: Record<string, unknown>;
  packData?: unknown[];
}

/** A fresh copy each time, so a test may edit it. */
export function fixture(
  name: "2400ac-plus-discharging" | "2400ac-plus-discharging-200w" | "2400ac-resting",
): RawReport {
  return JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"));
}

export function report(properties: Record<string, unknown> = {}): RawReport {
  const raw = fixture("2400ac-plus-discharging");
  return { ...raw, properties: { ...raw.properties, ...properties } };
}

export function fakeDeps(settings: Record<string, string> = {}) {
  const store = new Map(Object.entries(settings).map(([k, v]) => [`integration.zendure.${k}`, v]));
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child: vi.fn() };
  logger.child.mockReturnValue(logger);
  const deviceManager = {
    upsertFromDiscovery: vi.fn(),
    updateDeviceData: vi.fn(),
    updateDeviceStatus: vi.fn(),
  };
  const deps = {
    logger,
    deviceManager,
    settingsManager: {
      get: (k: string) => store.get(k),
      set: (k: string, v: string) => void store.set(k, v),
    },
  } as unknown as PluginDeps;
  return { deps, logger, deviceManager, store };
}
