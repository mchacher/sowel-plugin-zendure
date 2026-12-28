# Architecture: spec 002

```
client.ts ──JSON──▶ report.ts ──▶ recording.ts ──lines, situations, summary──▶ record.ts ──▶ records/<date>/
 (unchanged)        (unchanged)     (pure)                                      (files, Ctrl-C)
```

| File                            | Role                                                                          |
| ------------------------------- | ----------------------------------------------------------------------------- |
| `src/tools/recording.ts`        | New. Pure: takes each read with its times, gives the CSV line and the summary |
| `src/tools/record.ts`           | New. The command: loop, files, Ctrl-C                                         |
| `src/tools/mask.ts`             | New. The serial number masking of `probe.ts`, now shared                      |
| `src/tools/probe.ts`            | Uses `mask.ts`                                                                |
| `package.json`, `.gitignore`    | The `record` script; `records/`                                               |
| `README.md`, spec 001 `plan.md` | How to run the trial                                                          |

## Decisions

- **The offline count reuses `OFFLINE_AFTER_MS`** from `battery-session.ts`, on a rule rewritten in `recording.ts`. The session itself is not reused: it is tied to Sowel's device manager. A test runs the same sequence through both and compares.
- **A pause of the recorder** is a timer that fires more than 30 s late. `performance.now()` stops during sleep on some systems, so the wall clock and the monotonic clock are compared.
- **No dependency.** CSV and text, with `node:fs`.
- The tools are part of the released tarball, like `probe.ts`. Sowel never loads them.
