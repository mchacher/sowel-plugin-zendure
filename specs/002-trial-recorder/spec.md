# Spec 002: Recording a battery during its trial

**Status**: draft, waiting for approval

## Context

Spec 001 is merged but was never run on a real battery. What is left to prove (AC7, AC8) takes 48 h: the sign, the match with the Zendure app and the grid meter, no false offline. Today that needs a Sowel 1.109.0, not released yet, and someone watching its charts.

`npm run probe` reads once. No published report shows a 2400 AC+ **charging**: the two fixtures are one discharging and one at rest, and the charging case is only tested with edited values.

## Goals

1. Start the 48 h trial on the day the battery arrives, without Sowel.
2. Come out of it with figures to compare with the Zendure app, and a clear answer on the 60 s offline rule.
3. Collect one real report of each situation, ready to become a fixture.

## Non-goals

- **Replacing the check in Sowel.** AC7 and AC8 of spec 001 stay open until the plugin has run in a real Sowel.
- **Reading the grid meter.** The file carries the time of each reading, to be compared by hand with the meter's history.
- **Charts, a web page, a service.** One command, stopped with Ctrl-C.
- **Any change to what the plugin does in Sowel.** Nothing under `src/` outside `src/tools/` changes behaviour.

## Functional requirements

### FR1: The command

`npm run record -- <ip> [seconds]` reads the battery every 10 s, or every 5 to 20 s when given, until Ctrl-C. It uses the plugin's own `client.ts` and `report.ts`: same request, same retry, same refusals. It sends nothing but `GET /properties/report`.

It writes to a new folder, `records/<date and time>/`, that git ignores. A restart opens another folder and never overwrites one.

### FR2: Every reading in a file

`readings.csv`, one line per read, written at once so that a crash loses nothing: time (ISO 8601), result, duration of the request, every reading of spec 001 FR3, and the cause when the read failed.

### FR3: One report per situation

The first raw report of each situation is saved in `reports/<situation>.json`, serial numbers masked:

| Situation     | When                                            |
| ------------- | ----------------------------------------------- |
| `charging`    | `battery_power` above 50 W                      |
| `discharging` | `battery_power` below −50 W                     |
| `rest`        | between the two                                 |
| `backup`      | the backup socket gives or takes more than 20 W |
| `calibrating` | `calibrating` is true                           |
| `no-packs`    | the report carries no pack                      |
| `refused`     | the plugin refuses the report                   |

A report can fill several situations.

### FR4: The summary

Printed on Ctrl-C and saved in `summary.txt`, which is also refreshed every 10 minutes:

- duration, number of reads, failed reads by cause, slowest answer;
- the longest silence, and **how many times the plugin would have declared the battery offline**, by the rule of spec 001 FR4;
- energy charged and discharged in kWh, per local day and in total;
- lowest and highest level, highest charging and discharging power;
- the situations seen, and those still missing.

Energy holds each power until the next good read. A gap over 60 s is not counted, and its length is given: a figure with holes must say so.

### FR5: A computer that sleeps

A laptop that sleeps stops reading. That is not the battery's silence. When the clock shows that the recorder itself was suspended, the gap is reported as a pause of the recorder and counts neither as a silence nor as an offline.

## Acceptance criteria

- [ ] AC1: against a simulated battery, the file, the reports and the summary match what the battery sent
- [ ] AC2: no serial number in any file written
- [ ] AC3: one lost read gives no offline, 60 s of failures give one, like the plugin
- [ ] AC4: a suspended recorder reports a pause, not a silence
- [ ] AC5: stopped without warning, the readings already taken are in the file
- [ ] AC6: 48 h on the real battery

## Edge cases

| Case                                        | Behaviour                                                                          |
| ------------------------------------------- | ---------------------------------------------------------------------------------- |
| The battery does not answer at start        | Says so with the same advice as the plugin, and keeps trying                       |
| Another battery answers at the same address | Noted in the summary; its energy is added to the same total                        |
| Sowel reads the battery at the same time    | Not known to be safe: the README asks to run one at a time                         |
| Clock change                                | Durations use a monotonic clock; only the day an energy belongs to uses local time |
