/**
 * One `/properties/report` payload → what Sowel publishes (spec 001 FR2, FR3).
 *
 * Pure: no clock, no socket, no state. The field meanings and their evidence
 * are in specs/001-solarflow-battery/architecture.md.
 */

import type { DiscoveredData } from "./sowel-api.js";

/** The report answers, but it is not a battery this plugin can read. */
export class ReportError extends Error {
  constructor(
    readonly kind: "meter" | "unusable",
    message: string,
  ) {
    super(message);
    this.name = "ReportError";
  }
}

export interface BatteryReport {
  serial: string;
  /** The device's own spelling, e.g. `solarFlow2400AC+`. */
  product: string;
  /** Only what this report really says: an absent key keeps its last value in Sowel. */
  readings: Record<string, number | boolean>;
  /** Watts of panels plugged into the battery itself. Not published. */
  ownSolarW: number;
}

export const DATA: DiscoveredData[] = [
  { key: "battery_power", type: "number", category: "battery_power", unit: "W" },
  { key: "battery_level", type: "number", category: "home_battery_level", unit: "%" },
  { key: "temperature", type: "number", category: "temperature_device", unit: "°C" },
  { key: "pack_power", type: "number", category: "generic", unit: "W" },
  { key: "backup_power", type: "number", category: "generic", unit: "W" },
  { key: "min_level", type: "number", category: "generic", unit: "%" },
  { key: "max_level", type: "number", category: "generic", unit: "%" },
  { key: "calibrating", type: "boolean", category: "generic" },
  { key: "rssi", type: "number", category: "rssi", unit: "dBm" },
];

/**
 * No SolarFlow exchanges more than 4 kW. A value past this is a wrapped
 * integer or a glitch, never a measurement.
 */
const MAX_PLAUSIBLE_W = 10_000;

type Fields = Record<string, unknown>;

const isObject = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function number(fields: Fields, key: string, min: number, max: number): number | null {
  const v = fields[key];
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : null;
}

const watts = (fields: Fields, key: string, min = 0) => number(fields, key, min, MAX_PLAUSIBLE_W);

export function parseReport(payload: unknown): BatteryReport {
  if (!isObject(payload)) throw new ReportError("unusable", "The answer is not a Zendure report");
  const props = payload.properties;
  if (!isObject(props)) {
    // Zendure's meters answer on the same path, with flat fields.
    if ("total_power" in payload || "meterType" in payload) {
      throw new ReportError("meter", "This address is a Zendure meter, not the battery");
    }
    throw new ReportError("unusable", "The answer is not a Zendure report");
  }
  const serial = typeof payload.sn === "string" ? payload.sn.trim() : "";
  if (!serial) throw new ReportError("unusable", "The report has no serial number");

  const fromHouse = watts(props, "gridInputPower");
  const toHouse = watts(props, "outputHomePower");
  // Signed: negative when an inverter plugged into the backup socket feeds it.
  // Models without the socket do not send the field.
  const backup =
    props.gridOffPower === undefined ? 0 : watts(props, "gridOffPower", -MAX_PLAUSIBLE_W);
  if (fromHouse === null || toHouse === null || backup === null) {
    throw new ReportError("unusable", "The report has no usable power");
  }

  const readings: BatteryReport["readings"] = {
    // What crosses the battery's own socket, less what the backup socket takes.
    // Sowel's balance is `house = grid + solar - battery`: with this value it
    // holds to the watt, losses and backup loads counted as house consumption.
    battery_power: fromHouse - toHouse - backup,
  };
  const publish = (key: string, value: number | null) => {
    if (value !== null) readings[key] = value;
  };

  // At full power some units answer `electricLevel: 0` and no pack at all, for
  // up to an hour. That 0 is not a level.
  const hasPacks = Array.isArray(payload.packData) && payload.packData.length > 0;
  const level = number(props, "electricLevel", 0, 100);
  publish("battery_level", level === 0 && !hasPacks ? null : level);

  const deciKelvin = number(props, "hyperTmp", 2231, 3981);
  publish("temperature", deciKelvin === null ? null : Math.round(deciKelvin - 2731) / 10);

  const charge = watts(props, "outputPackPower");
  const discharge = watts(props, "packInputPower");
  publish("pack_power", charge === null || discharge === null ? null : charge - discharge);
  if (props.gridOffPower !== undefined) publish("backup_power", backup);

  // Tenths of a percent, whatever the documentation says (zenSDK issue 85).
  const minLevel = number(props, "minSoc", 0, 1000);
  const maxLevel = number(props, "socSet", 0, 1000);
  publish("min_level", minLevel === null ? null : minLevel / 10);
  publish("max_level", maxLevel === null ? null : maxLevel / 10);

  if (props.socStatus === 0 || props.socStatus === 1) {
    readings.calibrating = props.socStatus === 1;
  }
  publish("rssi", number(props, "rssi", -120, -1));

  return {
    serial,
    product: typeof payload.product === "string" ? payload.product : "",
    readings,
    ownSolarW: watts(props, "solarInputPower") ?? 0,
  };
}

const MODELS: Record<string, string> = {
  solarflow2400ac: "SolarFlow 2400 AC",
  solarflow2400acplus: "SolarFlow 2400 AC+",
};

/** `verified: false`: read all the same, but nobody checked its fields here. */
export function describeModel(product: string): { name: string; verified: boolean } {
  const token = product
    .toLowerCase()
    .replaceAll("+", "plus")
    .replace(/[^a-z0-9]/g, "");
  const name = MODELS[token];
  return name ? { name, verified: true } : { name: product || "SolarFlow", verified: false };
}
