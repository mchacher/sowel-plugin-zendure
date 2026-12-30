# Plan: spec 003

- [x] Facts and their sources
- [x] `report.ts`: setpoint held, ceilings, state of the battery
- [x] `client.ts`: `writePower`
- [x] `commander.ts`: lease, pace, checks, rest, another controller
- [x] `battery-session.ts`, `index.ts`: order, faster loop, crash, stop
- [x] Simulated battery
- [x] Manifest, README, CLAUDE.md, changelog
- [ ] Trial on the real battery, supervised (below)
- [ ] Release, once core spec 273 is out, with `sowelVersion` raised to it

## Test plan

| Module                 | Scenario                                                                                                                                                                                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `report`               | The real report at 200 W; setpoint by direction, leftover limit, unknown direction, missing field; ceilings missing                                                                                                                                                             |
| `client`               | On a loopback server: method, path, body with the four fields only, status, one retry after a drop, none after a refusal; the simulated battery over HTTP                                                                                                                       |
| `config`               | The manifest matches the code                                                                                                                                                                                                                                                   |
| `command`              | The whole plugin against the simulated battery, on a fake clock                                                                                                                                                                                                                 |
| `command`, order       | Bounds declared and followed, clamping, rounding, bad values, wrong key, wrong battery, before the first report, silence, refusal, no ceiling                                                                                                                                   |
| `command`, pace        | Two orders within 2 s, slow write, same value twice, value already held, faster reads                                                                                                                                                                                           |
| `command`, lease       | Renewed, ended, ended during a silence, lost rest, rest refused or ignored for an hour, someone else before the rest, second rest refused, sleep after 15 minutes at 0, power cut after the rest                                                                                |
| `command`, no order    | Nothing written without one, whatever the battery does; a crash on another battery                                                                                                                                                                                              |
| `command`, controllers | HEMS on for an hour then off, HEMS against a changing setpoint, one takeover, a lost write, a setpoint never shown, a battery that restarts twice                                                                                                                               |
| `command`, battery     | Full, empty, its own small charge, a lost charge order, calibration, ceiling lowered                                                                                                                                                                                            |
| `command`, life        | Clean stop, stop with a write on its way, stop with a silent battery, stop that gives up, a rest lost then sent again, a start during a stop, crash, a battery that ignores the writes, restart within the lease, other serial number and back, late report, unwritable setting |

The last test of `command` is a random one: 150 runs of 40 events (orders, takeovers, restarts, silences, refusals, writes ignored, slow writes, another serial number, plugin restarts), always the same for a given seed. It holds one rule: once Sowel is silent and the battery answers, the battery is at rest or on a power someone else gave it.

## Trial on the real battery

First setpoints, 2026-12-30, sent by a script on the same requests, without the plugin:

| Asked               | Shown in the report after | Reached after |
| ------------------- | ------------------------- | ------------- |
| -100 W, from rest   | 0.9 s                     | 7.7 s         |
| -600 W, then -900 W | 0.9 s                     | 2.6 s, 1.8 s  |
| 0 W                 | 0.9 s                     | 1.8 s         |
| 300 W, from rest    | 0.9 s                     | 9.4 s         |

Each was held to the watt, and nothing took the battery back (22 s at most for one setpoint).

Supervised, the Zendure app open, the level between 30 and 80 %, nothing on the backup socket. Stop at the first surprise: turn the option off in Sowel, and set the power in the app.

1. **Option off, HEMS on.** Update, and compare `battery_setpoint` and the two ceilings with the app for an hour. Nothing is written.
2. **Battery removed from HEMS, option still off.** Done 2026-12-30: the local API still answers, the battery went to 0 W and stayed there. The app had moved its country, its safe power and its minimum level: put them back before going on.
3. **Option on, order 0.** Nothing is written, and the battery stays at rest.
4. **Discharge 100 W for 2 minutes**, less than the house uses. `battery_setpoint` shows -100 after 2 to 3 s, the power follows, the grid meter drops by as much.
5. **Let the lease end.** Within about 70 s the battery is at rest, and `smartMode` is 0 in `npm run probe`.
6. **Charge 200 W for 2 minutes**, then order 0.
7. **Stop the plugin during a discharge of 100 W**: at rest within 5 s. Then the same by stopping Sowel.
8. **Kill Sowel during a discharge of 100 W.** The battery keeps going, that is expected. Start Sowel again: at rest within 20 s.
9. **Change the setpoint every 2 s for 5 minutes**, between 100 and 300 W, and count the lost ones.
10. **30 W, then 10 W**: what does the battery hold, and what does it give?
11. **From discharge to charge in one order**, 200 W each way.
12. **HEMS on again on purpose**, for 2 minutes, with 100 W: Sowel steps aside and says why.
13. **At rest after a lease, cut the battery's power** for a minute. It must come back at rest. This is the only check of the flash rule of FR5.
14. **The ceilings**: full charge, then full discharge, one minute each.
15. **Full, then empty**, with a setpoint held: what does it do with its limits?
