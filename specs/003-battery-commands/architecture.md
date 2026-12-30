# Architecture: spec 003

```
Sowel ──executeOrder──▶ index.ts ──▶ battery-session.ts ──▶ commander.ts ──PowerWrite──▶ client.ts ──POST──▶ battery
                                        │  switch, identity     ▲  lease, pace, checks                          │
                                        └── report (with the time it was asked) ◀────────── GET ────────────────┘
```

| File                           | Change                                                                                              |
| ------------------------------ | --------------------------------------------------------------------------------------------------- |
| `src/commander.ts`             | New. One battery's setpoint: lease, queue, comparison with the reports, rest. No socket, no setting |
| `src/client.ts`                | `writePower`. `PowerWrite` is the closed list of what can be written                                |
| `src/report.ts`                | `ControlState`: setpoint held, ceilings, `smartMode`, calibration, level limit. Three readings      |
| `src/battery-session.ts`       | Who may command, order declared with its bounds, faster loop, memory of a crash                     |
| `src/config.ts`                | The switch `command`                                                                                |
| `src/index.ts`                 | `executeOrder`, a stop that waits for the rest, the warning in the status detail                    |
| `scripts/simulated-battery.ts` | New. A battery in memory, over HTTP if needed                                                       |

## The commander

It follows one **goal**, a setpoint or the rest. It remembers the last four setpoints written and those that may be in the battery's flash: this is what tells a value of Sowel from someone else's. Four events move the goal:

| Event                | Effect                                                                                         |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| `order(w)`           | Same goal, nothing wrong: renew. Otherwise a new goal, and a write unless the battery holds it |
| lease or `release()` | The goal becomes the rest                                                                      |
| `onReport`           | Nothing if a write is on its way or less than 3 s old when the report was asked. Else compare  |
| `stop()`             | Cut the write, wait for the gap, write the rest once                                           |

The queue holds one write. A newer one replaces it and its order resolves. Reads are not held back by writes: a read can take 8 s to fail, a setpoint cannot wait for it.

The memory (`integration.zendure.commanding`) holds the serial number. After a clean stop it stays, because nothing has shown the rest yet: Sowel gives all its plugins 4 s to stop, one after the other. The next start checks, and clears it.

Times are taken from `performance.now()`: a clock set by the network does not end a lease.

## Where each fact comes from

Sources: [hassio-zendure-restapi](https://github.com/windsurf/hassio-zendure-restapi) at `5142269` (HZR), [Omnibattery](https://github.com/ffunes/Omnibattery) `drivers/zendure.py` at `6c63d53` (OMN, tested on a 2400 AC+), [zenSDK](https://github.com/Zendure/zenSDK) at `9b68389` (ZEN), [Zendure-HA](https://github.com/Zendure/Zendure-HA) at `0b7b848` (ZHA). Facts only, no line of code.

| Fact                                                                                         | Source                                                                                     |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `POST /properties/write` with `{sn, properties}`, `sn` required, several properties at once  | ZEN `README.md`; HZR `api.py` (512 bytes at most, ours are about 130)                      |
| `acMode` 1 charges, 2 discharges                                                             | ZEN `en_properties.md`; ZHA `device.py`, `charge` and `discharge`                          |
| The rest: both limits 0 and `smartMode` 0, without `acMode`                                  | HZR `docs/controller.md` (standby); OMN `_DEEP_STANDBY_PAYLOAD`, measured on a 2400 AC+    |
| `smartMode` 1 stays out of flash; it is sticky and keeps the battery awake                   | ZEN `en_properties.md`; OMN; HZR `docs/controller.md`                                      |
| Awake at 0 W it draws 19 W (2400 AC+) to 36 W (3000 Mix AC+), asleep about 5 W               | OMN `_DEEP_STANDBY_AFTER_S`; HZR `README2.md`                                              |
| What is written while the flag is 0 goes to flash and comes back after a restart             | HZR `README2.md`, "What happens with a Zendure firmware upgrade" (3000 Mix AC+)            |
| A command less than about 1.3 s after another is lost: 25 % at one per second, none at 2 s   | HZR `README2.md`, "How fast the device follows"                                            |
| A new limit is shown after 2 to 3 s                                                          | OMN `apply_setpoint` (2400 AC+); HZR, same page                                            |
| The power starts after 6 to 15 s from standstill, stops in 2 to 5 s, ramp about 200 W/s      | HZR, same page                                                                             |
| `inverseMaxPower` and `chargeMaxLimit` are the ceilings set in the app; the device clamps    | HZR `README2.md`, "The Safe power setting"; OMN `apply_setpoint`                           |
| With HEMS on, a setpoint is taken back after 10 to 14 s; "Add to HEMS" off leaves the API on | OMN, header of the file; HZR `README2.md`, tested on a 2400 AC                             |
| The device keeps its last limit when nobody speaks to it                                     | HZR `docs/controller.md`, line 104                                                         |
| `socLimit` 1 is full, 2 is empty                                                             | ZHA `const.py` (`SOCFULL`, `SOCEMPTY`); the 2400 AC fixture, at its minimum level, shows 2 |
| Empty, the battery may set a charge of about 27 W by itself                                  | HZR `docs/controller.md` (800 Plus)                                                        |
| `socStatus` 1: it calibrates and ignores setpoints                                           | OMN `is_self_managed`                                                                      |
| 30 W is accepted and held. Zendure's own integration starts at 50 W                          | HZR `docs/controller.md` and `README2.md` (31 W measured); ZHA `POWER_START`               |
| Under 50 W most of the energy is lost in the converter                                       | HZR `docs/controller.md`                                                                   |
| `smartMode` 1 with a load on the backup socket: no charge                                    | OMN `apply_setpoint`, issue 882 (2400 AC+)                                                 |
| Under Zendure's own plan the report shows the same fields, with `smartMode` 0                | Real report of a 2400 AC+ at 200 W, fixture `2400ac-plus-discharging-200w.json`            |

**Not established**, and so not used: the body of the answer to a write (only its status counts), the answer to a wrong `sn`, whether the `smartMode` of a request counts for its own limits, whether HEMS writes on a fixed rhythm or some time after a command (the simulated battery does both), `derateFlag`, `chargeAvailPower` and `dischargeAvailPower`. `remainOutTime` is documented but was never compared with a real discharge: not published.

## Contract with Sowel

- `set_battery_power` and `battery_setpoint` are new categories of core spec 273. A Sowel that does not know them stores them and binds nothing.
- Sowel calls `executeOrder` again 2 s after a rejection, and may replay an order when a device comes back. An old setpoint replayed that way lives 60 s, then the lease ends.
- A device already bound does not bind a new reading or order by itself.

## The simulated battery

`npm run simulate -- [port]`, or `serve(new SimulatedBattery())` from a test. It listens on 127.0.0.1 only. It loses a command sent too soon, shows a limit after 2.2 s, starts after 4 s more, ramps at 200 W/s, clamps to its ceilings, keeps a flash, can be full, empty, calibrating, silent, restarted, or taken back by HEMS after 12 s. `GET /sim` gives its state and every write received, `POST /sim` changes its settings.

It is in `scripts/`, outside `dist/`, so it is not in a release. Node 24 runs it without a build.
