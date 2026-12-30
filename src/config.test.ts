import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  mayCommand,
  MAX_POLL_S,
  MIN_POLL_S,
  parseHost,
  readConfig,
  SETTINGS_SCHEMA,
} from "./config.js";
import { fakeDeps } from "./fakes.testing.js";

const read = (s: Record<string, string>) => readConfig(fakeDeps(s).deps.settingsManager);

describe("parseHost", () => {
  it.each([
    ["192.168.1.60", "192.168.1.60", 80],
    [" http://192.168.1.60/ ", "192.168.1.60", 80],
    ["battery.lan:8080", "battery.lan", 8080],
    ["[fd00::1]", "fd00::1", 80],
  ])("accepts %s", (raw, host, port) => expect(parseHost(raw)).toEqual({ host, port }));

  it.each(["", "https://192.168.1.60", "192.168.1.999", "a b", "user@host", "host?x", "host/path"])(
    "refuses %s",
    (raw) => expect(parseHost(raw)).toBeNull(),
  );
});

describe("readConfig", () => {
  it("is null without an address", () => expect(read({ host: "  " })).toBeNull());
  it("flags an address that cannot be one", () => expect(read({ host: "a b" })).toBe("invalid"));
  it.each([
    ["", 10],
    ["abc", 10],
    ["1", 5],
    ["15", 15],
    ["300", 20],
  ])("poll_interval %j reads every %i s", (poll_interval, seconds) =>
    expect(read({ host: "192.168.1.60", poll_interval })).toMatchObject({
      pollIntervalMs: seconds * 1000,
    }),
  );
});

it.each([
  [{}, false],
  [{ command: "" }, false],
  [{ command: "false" }, false],
  [{ command: "1" }, false],
  [{ command: "true" }, true],
])("with the settings %j, commanding the battery is %s", (settings, allowed) =>
  expect(mayCommand(fakeDeps(settings).deps.settingsManager)).toBe(allowed),
);

it("the manifest carries the same settings and version as the code", () => {
  const json = (f: string) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), "utf8"));
  expect(json("manifest.json").settings).toEqual(SETTINGS_SCHEMA);
  // The Connections page refuses what the code would silently correct.
  const shown = json("manifest.json").connection.settings;
  expect(Object.keys(shown)).toEqual(SETTINGS_SCHEMA.map((s) => s.key));
  expect(shown.poll_interval).toMatchObject({ min: MIN_POLL_S, max: MAX_POLL_S });
  expect(json("manifest.json").version).toBe(json("package.json").version);
});
