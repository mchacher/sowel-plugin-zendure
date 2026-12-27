/**
 * `npm run probe -- <ip>`: what the plugin reads on a battery, without Sowel.
 * Prints the readings, then the raw report with the serial numbers masked, so
 * the output can be pasted in an issue.
 */

import { readReport } from "../client.js";
import { parseHost } from "../config.js";
import { describeModel, parseReport } from "../report.js";

const target = parseHost(process.argv[2] ?? "");
if (!target) {
  console.error("Usage: npm run probe -- <battery ip>");
  process.exit(2);
}
try {
  const raw = await readReport(target, new AbortController().signal);
  try {
    const report = parseReport(raw);
    console.log(describeModel(report.product).name);
    console.table(report.readings);
  } catch (err) {
    console.error(`Not readable as a battery: ${(err as Error).message}`);
    process.exitCode = 1;
  }
  const mask = (key: string, value: unknown) =>
    /^(sn|deviceId|deviceKey)$/i.test(key) && value ? "***" : value;
  console.log(JSON.stringify(raw, mask, 2));
} catch (err) {
  console.error(`The battery did not answer: ${(err as Error).message}`);
  process.exitCode = 1;
}
