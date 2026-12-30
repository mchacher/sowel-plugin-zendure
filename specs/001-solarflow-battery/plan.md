# Plan: spec 001

- [x] Field map from the documentation and two real reports
- [x] `report.ts`, `client.ts`, `battery-session.ts`, `index.ts`
- [x] Tests below
- [x] Run in a real Sowel (core `main` with spec 258) against a simulated battery
- [ ] Release 0.1.0 as a beta, and its registry entry in the core
- [ ] Check on the real battery, with that release, then drop the word beta

## Test plan

| Module     | Scenario                                                                                                                   |
| ---------- | -------------------------------------------------------------------------------------------------------------------------- |
| `report`   | Two real reports; the five situations of FR2; no backup socket; level 0; bad powers; bad extras; a meter; not a report     |
| `config`   | Addresses accepted and refused; period bounds; the manifest matches the code                                               |
| `client`   | On a local HTTP server: the request, one retry on a drop and a 431, no redirect, bad answers, refusal, timeouts, abort     |
| `index`    | Not configured, bad address, battery off at start, publishing, short and long silence, restart, replacement, stop, refresh |
| Real Sowel | Install, settings, device, automatic binding, sign, level 0, stored energy, offline and back, stop, only `GET`             |

## Check on the real battery

1. `npm run probe -- <ip>`: it answers with HEMS on, and the model is « SolarFlow 2400 AC+ ».
2. While it charges, `battery_power` is positive, and close to the power in the Zendure app.
3. While it discharges, it is negative.
4. The jump of the grid meter when the battery starts or stops matches `battery_power` within a few percent.
5. If something is plugged into the backup socket: `battery_power` stays near 0 while the battery rests.
6. Save a report charging, discharging and at rest as fixtures.
7. 48 h: no false offline, and Sowel's day of charge and discharge is close to the app's.
