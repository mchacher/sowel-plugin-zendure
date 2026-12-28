import { describe, expect, it } from "vitest";
import { fixture, report } from "./fakes.testing.js";
import { DATA, describeModel, parseReport, ReportError } from "./report.js";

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
      rssi: -55,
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

describe("the categories", () => {
  it("declares the power and the level the home battery of Sowel binds", () => {
    const category = (key: string) => DATA.find((d) => d.key === key)?.category;
    expect(category("battery_power")).toBe("battery_power");
    // Core spec 271: one category for the charge of a home battery and of a car.
    expect(category("battery_level")).toBe("battery_level");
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
