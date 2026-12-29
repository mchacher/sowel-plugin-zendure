# Plan: spec 002

- [ ] `mask.ts`, taken out of `probe.ts`
- [ ] `recording.ts` and its tests
- [ ] `record.ts`, the script, `records/` ignored by git
- [ ] README, and the trial steps in spec 001's `plan.md`
- [ ] One run of a few minutes against a simulated battery
- [ ] 48 h on the real battery

## Test plan

| Module      | Scenario                                                                       | Expected                                               |
| ----------- | ------------------------------------------------------------------------------ | ------------------------------------------------------ |
| `recording` | 2400 W for an hour, then −800 W for an hour                                    | 2.4 kWh charged, 0.8 kWh discharged                    |
| `recording` | A gap of 5 minutes in a steady charge                                          | Not counted, and its length given                      |
| `recording` | Charge across local midnight                                                   | Split between the two days                             |
| `recording` | One failed read; 60 s of failures; back; the same through the plugin's session | 0, then 1 offline, the same as the session             |
| `recording` | A timer 10 minutes late                                                        | A pause of the recorder, no silence, no offline        |
| `recording` | The two fixtures, a report without packs, a refused one                        | The right situations, the missing ones listed          |
| `mask`      | The two fixtures                                                               | No serial number left, everything else unchanged       |
| `record`    | Simulated battery: reads, failures, Ctrl-C, then a hard kill                   | Files complete, exit code 0 on Ctrl-C, only `GET` sent |
