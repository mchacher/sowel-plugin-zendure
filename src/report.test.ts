import { describe, expect, it } from "vitest";
import { fixture, report } from "./fakes.testing.js";
import { DATA, dataOf, describeModel, parseReport, ReportError } from "./report.js";

const power = (p: Record<string, unknown>) => parseReport(report(p)).readings.battery_power;

describe("parseReport on real reports", () => {
  it("reads a 2400 AC+ (local API version 4) discharging 800 W", () => {
    const r = parseReport(fixture("2400ac-plus-discharging"));
    expect(r).toMatchObject({ serial: "TEST2400ACPLUS1", product: "solarFlow2400AC+" });
    expect(r.readings).toEqual({
      battery_power: -800,
      battery_level: 15,
      temperature: 34,
      pack_power: -800,
      backup_power: 0,
      min_level: 11.5,
      max_level: 100,
      calibrating: false,
      cell_voltage_min: 3.12,
      cell_voltage_max: 3.14,
      pack_voltage: 46.92,
      pack_current: -17.4,
      cell_temperature: 31,
      level_limit: "none",
      awake: true,
      fault_level: 0,
      battery_setpoint: -800,
      max_charge_power: 2400,
      max_discharge_power: 2400,
      rssi: -55,
    });
  });

  it("reads a 2400 AC+ that Zendure's own plan discharges at 200 W", () => {
    const { readings, control } = parseReport(fixture("2400ac-plus-discharging-200w"));
    expect(readings).toMatchObject({
      battery_power: -200,
      battery_level: 63,
      battery_setpoint: -200,
      max_charge_power: 2400,
      max_discharge_power: 900,
    });
    expect(control).toEqual({
      setpoint: -200,
      bounds: { min: -900, max: 2400 },
      awake: false,
      calibrating: false,
      atLimit: null,
      backupW: 0,
    });
  });

  it("reads a 2400 AC (version 3) at rest", () => {
    const { readings } = parseReport(fixture("2400ac-resting"));
    expect(readings).toMatchObject({ battery_power: 0, battery_level: 35, min_level: 35 });
  });

  it("publishes only declared keys", () => {
    const declared = DATA.map((d) => d.key);
    const { readings } = parseReport(fixture("2400ac-plus-discharging"));
    expect(declared).toEqual(expect.arrayContaining(Object.keys(readings)));
  });
});

describe("the setpoint the battery holds", () => {
  const setpoint = (p: Record<string, unknown>) => parseReport(report(p)).control.setpoint;

  it.each([
    [{ acMode: 1, inputLimit: 600, outputLimit: 0 }, 600],
    [{ acMode: 2, inputLimit: 0, outputLimit: 350 }, -350],
    // Some tools leave the other limit behind: the direction decides.
    [{ acMode: 1, inputLimit: 600, outputLimit: 350 }, 600],
    [{ acMode: 2, inputLimit: 600, outputLimit: 0 }, 0],
    [{ acMode: 1, inputLimit: 0, outputLimit: 0 }, 0],
    // A direction nobody documented says nothing, unless both limits are 0.
    [{ acMode: 4, inputLimit: 600, outputLimit: 0 }, null],
    [{ acMode: 4, inputLimit: 0, outputLimit: 0 }, 0],
    [{ acMode: 2, inputLimit: 0, outputLimit: undefined }, null],
  ])("%j is %s", (props, watts) => expect(setpoint(props)).toBe(watts));

  it("is left out of the readings when the report does not say it", () => {
    const { readings } = parseReport(report({ outputLimit: undefined }));
    expect(readings).not.toHaveProperty("battery_setpoint");
    expect(readings).toHaveProperty("battery_power");
  });

  it("has no bounds without both ceilings", () => {
    expect(parseReport(report({ chargeMaxLimit: undefined })).control.bounds).toBeNull();
    expect(parseReport(fixture("2400ac-resting")).control).toMatchObject({
      bounds: { min: -1400, max: 1400 },
      atLimit: "empty",
    });
  });
});

describe("the packs (spec 004)", () => {
  const packs = (...packData: Record<string, unknown>[]) =>
    parseReport({ ...report(), packData } as never);

  it("the current has the sign of the power, and their product is the pack's power", () => {
    const { readings } = parseReport(fixture("2400ac-plus-discharging-200w"));
    expect(readings).toMatchObject({ pack_current: -4.5, pack_voltage: 48.2, awake: false });
    // The packs themselves said 216 W.
    expect(4.5 * 48.2).toBeCloseTo(216, -1);
    expect(packs({ batcur: 152 }).readings.pack_current).toBe(15.2);
    expect(packs({ batcur: 0 }).readings.pack_current).toBe(0);
  });

  it("two packs: the extreme cells, the warmest, the sum of the currents, and a level each", () => {
    const raw = fixture("2400ac-resting");
    expect(raw.packData).toHaveLength(2);
    const r = packs(
      { minVol: 318, maxVol: 325, maxTemp: 2951, batcur: 65_436, socLevel: 40 },
      { minVol: 309, maxVol: 321, maxTemp: 2991, batcur: 65_486, socLevel: 31 },
    );
    expect(r.readings).toMatchObject({
      cell_voltage_min: 3.09,
      cell_voltage_max: 3.25,
      cell_temperature: 26,
      pack_current: -15,
      pack_1_level: 40,
      pack_2_level: 31,
    });
    expect(dataOf(r).map((d) => d.key)).toEqual([
      ...DATA.map((d) => d.key),
      "pack_1_level",
      "pack_2_level",
    ]);
    expect(dataOf(parseReport(report()))).toEqual(DATA);
  });

  it("no pack, or a pack that says nothing usable: nothing is invented", () => {
    for (const r of [packs(), packs({ minVol: 0, maxVol: 65_535, maxTemp: 0, batcur: "x" })]) {
      for (const key of [
        "cell_voltage_min",
        "cell_voltage_max",
        "cell_temperature",
        "pack_current",
      ])
        expect(r.readings).not.toHaveProperty(key);
      expect(r.readings.battery_power).toBe(-800);
    }
    // One current missing: the sum would be false.
    expect(packs({ batcur: 10 }, { batcur: null }).readings).not.toHaveProperty("pack_current");
  });

  it("a level limit nobody documented is said as such", () => {
    const limit = (socLimit: unknown) => parseReport(report({ socLimit })).readings.level_limit;
    expect([0, 1, 2, 7, undefined].map(limit)).toEqual([
      "none",
      "full",
      "empty",
      "other",
      undefined,
    ]);
  });
});

describe("the categories", () => {
  it("declares the power and the level the home battery of Sowel binds", () => {
    const category = (key: string) => DATA.find((d) => d.key === key)?.category;
    expect(category("battery_power")).toBe("battery_power");
    // Core spec 271: one category for the charge of a home battery and of a car.
    expect(category("battery_level")).toBe("battery_level");
    // Core spec 273.
    expect(category("battery_setpoint")).toBe("battery_setpoint");
  });
});

describe("the sign and the balance", () => {
  // Core spec 258: house = grid + solar - battery. `house` is what the
  // appliances really draw, backup socket and converter losses included.
  const cases = [
    {
      name: "charging from the sun",
      props: { gridInputPower: 1500, outputHomePower: 0, gridOffPower: 0 },
      battery: 1500,
      grid: -200,
      solar: 2000,
      house: 300,
    },
    {
      name: "discharging in the evening",
      props: { gridInputPower: 0, outputHomePower: 700, gridOffPower: 0 },
      battery: -700,
      grid: 0,
      solar: 0,
      house: 700,
    },
    {
      name: "at rest, the grid feeds the backup socket (zenSDK issue 115)",
      props: { gridInputPower: 98, outputHomePower: 0, gridOffPower: 98 },
      battery: 0,
      grid: 398,
      solar: 0,
      house: 398,
    },
    {
      name: "the battery feeds the backup socket",
      props: { gridInputPower: 0, outputHomePower: 0, gridOffPower: 120 },
      battery: -120,
      grid: 300,
      solar: 0,
      house: 420,
    },
    {
      name: "an inverter plugged into the backup socket charges the battery",
      props: { gridInputPower: 0, outputHomePower: 0, gridOffPower: -500 },
      battery: 500,
      grid: 300,
      solar: 500,
      house: 300,
    },
  ];
  it.each(cases)("$name", ({ props, battery, grid, solar, house }) => {
    expect(power(props)).toBe(battery);
    expect(grid + solar - battery).toBe(house);
  });

  it("reads a model without a backup socket", () => {
    const raw = report({ gridInputPower: 400, outputHomePower: 0 });
    delete raw.properties.gridOffPower;
    const { readings } = parseReport(raw);
    expect(readings.battery_power).toBe(400);
    expect(readings).not.toHaveProperty("backup_power");
  });
});

describe("values that are not measurements", () => {
  it("leaves out a level of 0 when the packs are missing", () => {
    const raw = { ...report({ electricLevel: 0, gridInputPower: 2400, outputHomePower: 0 }) };
    delete raw.packData;
    const { readings } = parseReport(raw);
    expect(readings).not.toHaveProperty("battery_level");
    expect(readings.battery_power).toBe(2400);
    expect(parseReport({ ...raw, packData: [] }).readings).not.toHaveProperty("battery_level");
  });

  it("keeps a level of 0 when the packs are there", () => {
    expect(parseReport(report({ electricLevel: 0 })).readings.battery_level).toBe(0);
  });

  it.each([
    ["missing", { gridInputPower: undefined }],
    ["text", { outputHomePower: "800" }],
    ["negative", { outputHomePower: -5 }],
    ["wrapped integer", { gridInputPower: 65436 }],
    ["wrapped backup power", { gridOffPower: 65436 }],
  ])("refuses the whole report on a %s power", (_name, props) => {
    expect(() => parseReport(report(props))).toThrow(ReportError);
  });

  it("drops an implausible extra and keeps the rest", () => {
    const { readings } = parseReport(report({ hyperTmp: 0, rssi: 0, socStatus: 7, minSoc: "x" }));
    for (const key of ["temperature", "rssi", "calibrating", "min_level"]) {
      expect(readings).not.toHaveProperty(key);
    }
    expect(readings.battery_power).toBe(-800);
  });
});

describe("what is not a battery", () => {
  it("names a Zendure meter", () => {
    expect(() => parseReport({ deviceId: "x", total_power: 120 })).toThrow(
      expect.objectContaining({ kind: "meter" }),
    );
  });
  it.each([null, [], "ok", {}, { properties: {} }, { ...report(), sn: " " }])(
    "refuses %j",
    (payload) => expect(() => parseReport(payload)).toThrow(ReportError),
  );
});

describe("describeModel", () => {
  it.each([
    ["solarFlow2400AC+", "SolarFlow 2400 AC+", true],
    ["Solarflow 2400 AC", "SolarFlow 2400 AC", true],
    ["solarFlow2400Pro", "solarFlow2400Pro", false],
    ["", "SolarFlow", false],
  ])("%s", (product, name, verified) => {
    expect(describeModel(product)).toEqual({ name, verified });
  });
});
