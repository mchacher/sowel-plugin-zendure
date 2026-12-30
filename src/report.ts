/**
 * One `/properties/report` payload → what Sowel publishes (spec 001 FR2, FR3).
 *
 * Pure: no clock, no socket, no state. The field meanings and their evidence
 * are in the architecture.md of specs 001 and 003.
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
  readings: Record<string, number | boolean | string>;
  /** Packs whose own level is published: none with a single one, whose level is the battery's. */
  packs: number;
  /** Watts of panels plugged into the battery itself. Not published. */
  ownSolarW: number;
  control: ControlState;
}

/** What the battery says of its own command (spec 003 FR4). Signed: positive while charging. */
export interface ControlState {
  /** The setpoint it holds, or null when the report does not say. */
  setpoint: number | null;
  /** What it accepts: its two ceilings, set in the Zendure app. */
  bounds: { min: number; max: number } | null;
  /** `smartMode` 1: the setpoint is in RAM, and the battery cannot sleep. */
  awake: boolean;
  /** It charges on its own and ignores setpoints. */
  calibrating: boolean;
  /** At one of its level limits it closes a direction by itself. */
  atLimit: "full" | "empty" | null;
  backupW: number;
}

export const DATA: DiscoveredData[] = [
  { key: "battery_power", type: "number", category: "battery_power", unit: "W" },
  { key: "battery_level", type: "number", category: "battery_level", unit: "%" },
  { key: "temperature", type: "number", category: "temperature_device", unit: "°C" },
  { key: "pack_power", type: "number", category: "generic", unit: "W" },
  { key: "backup_power", type: "number", category: "generic", unit: "W" },
  { key: "min_level", type: "number", category: "generic", unit: "%" },
  { key: "max_level", type: "number", category: "generic", unit: "%" },
  { key: "calibrating", type: "boolean", category: "generic" },
  { key: "battery_setpoint", type: "number", category: "battery_setpoint", unit: "W" },
  { key: "max_charge_power", type: "number", category: "generic", unit: "W" },
  { key: "max_discharge_power", type: "number", category: "generic", unit: "W" },
  // Spec 004: what the packs say. The lowest cell tells the truth when the level does not.
  { key: "cell_voltage_min", type: "number", category: "battery_cell_voltage", unit: "V" },
  { key: "cell_voltage_max", type: "number", category: "battery_cell_voltage", unit: "V" },
  { key: "pack_voltage", type: "number", category: "generic", unit: "V" },
  { key: "pack_current", type: "number", category: "generic", unit: "A" },
  { key: "cell_temperature", type: "number", category: "generic", unit: "°C" },
  {
    key: "level_limit",
    type: "enum",
    category: "generic",
    enumValues: ["none", "full", "empty", "other"],
  },
  { key: "awake", type: "boolean", category: "generic" },
  { key: "fault_level", type: "number", category: "generic" },
  { key: "rssi", type: "number", category: "rssi", unit: "dBm" },
];

/** What a battery with several packs declares: one level each, on top of `DATA`. */
export function dataOf({ packs }: Pick<BatteryReport, "packs">): DiscoveredData[] {
  return [
    ...DATA,
    ...Array.from({ length: packs }, (_, i): DiscoveredData => ({
      key: `pack_${i + 1}_level`,
      type: "number",
      category: "generic",
      unit: "%",
    })),
  ];
}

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
  const packs = (Array.isArray(payload.packData) ? payload.packData : []).filter(isObject);
  const hasPacks = packs.length > 0;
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
  const several = packs.length > 1 ? packs.length : 0;
  readPacks(props, packs, publish);
  if (typeof props.socLimit === "number") {
    readings.level_limit = ["none", "full", "empty"][props.socLimit] ?? "other";
  }
  if (props.smartMode === 0 || props.smartMode === 1) readings.awake = props.smartMode === 1;
  publish("fault_level", number(props, "faultLevel", 0, 1000));

  const maxCharge = watts(props, "chargeMaxLimit");
  const maxDischarge = watts(props, "inverseMaxPower");
  publish("max_charge_power", maxCharge);
  publish("max_discharge_power", maxDischarge);
  const setpoint = heldSetpoint(props);
  publish("battery_setpoint", setpoint);

  return {
    serial,
    product: typeof payload.product === "string" ? payload.product : "",
    readings,
    packs: several,
    ownSolarW: watts(props, "solarInputPower") ?? 0,
    control: {
      setpoint,
      bounds:
        maxCharge === null || maxDischarge === null
          ? null
          : { min: 0 - maxDischarge, max: maxCharge },
      awake: props.smartMode === 1,
      calibrating: props.socStatus === 1,
      atLimit: props.socLimit === 1 ? "full" : props.socLimit === 2 ? "empty" : null,
      backupW: backup,
    },
  };
}

/**
 * What the packs say (spec 004). Of several, the lowest and the highest cell and
 * the warmest: one weak cell is what stops a battery. A pack that gives no
 * voltage is left out, but one missing current makes the sum false: none is given.
 */
function readPacks(
  props: Fields,
  packs: Fields[],
  publish: (key: string, value: number | null) => void,
): void {
  const all = (key: string, min: number, max: number) =>
    packs.map((pack) => number(pack, key, min, max)).filter((v) => v !== null);
  const volts = (values: number[], pick: (...v: number[]) => number) =>
    values.length === 0 ? null : pick(...values) / 100;
  publish("cell_voltage_min", volts(all("minVol", 100, 500), Math.min));
  publish("cell_voltage_max", volts(all("maxVol", 100, 500), Math.max));
  const packVolts = number(props, "BatVolt", 1000, 10_000);
  publish("pack_voltage", packVolts === null ? null : packVolts / 100);
  // Tenths of an ampere in 16 bits: 65362 is -17.4 A, positive while charging.
  const currents = all("batcur", 0, 65_535).map((v) => (v > 32_767 ? v - 65_536 : v));
  const known = currents.length > 0 && currents.length === packs.length;
  publish("pack_current", known ? currents.reduce((a, b) => a + b, 0) / 10 : null);
  const warmest = all("maxTemp", 2231, 3981);
  publish(
    "cell_temperature",
    warmest.length === 0 ? null : Math.round(Math.max(...warmest) - 2731) / 10,
  );
  if (packs.length > 1) {
    packs.forEach((pack, i) => publish(`pack_${i + 1}_level`, number(pack, "socLevel", 0, 100)));
  }
}

/** `acMode` says which of the two limits counts: 1 to charge, 2 to discharge. */
function heldSetpoint(props: Fields): number | null {
  const charge = watts(props, "inputLimit");
  const discharge = watts(props, "outputLimit");
  if (charge === null || discharge === null) return null;
  if (charge === 0 && discharge === 0) return 0;
  if (props.acMode === 1) return charge;
  // `0 - x`: a plain minus makes -0 of a 0.
  return props.acMode === 2 ? 0 - discharge : null;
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
