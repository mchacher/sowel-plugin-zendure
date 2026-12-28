# Architecture: spec 001

```
battery ──GET /properties/report──▶ client.ts ──JSON──▶ report.ts ──readings──▶ battery-session.ts ──▶ Sowel
                                     (socket)            (pure)                  (clock, online/offline)
```

| File                     | Role                                                          |
| ------------------------ | ------------------------------------------------------------- |
| `src/index.ts`           | `createPlugin`, status and its detail, settings               |
| `src/config.ts`          | Settings to an address and a period                           |
| `src/client.ts`          | The only socket. Read only by construction                    |
| `src/report.ts`          | Payload to readings: the field map, the balance, the refusals |
| `src/battery-session.ts` | Poll loop, device declaration, offline rule                   |
| `src/tools/probe.ts`     | Reads a battery without Sowel, serial numbers masked          |

No runtime dependency. `node:http` rather than `fetch`: the device closes idle connections, and a pooled one fails on its next use.

## Where each fact comes from

| Fact                                                          | Source                                                                                              |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Path, field names, units                                      | [zenSDK](https://github.com/Zendure/zenSDK) `docs/en_properties.md`                                 |
| Real report of a 2400 AC+, local API version 4                | [hassio-zendure-restapi #22](https://github.com/windsurf/hassio-zendure-restapi/issues/22), fixture |
| Real report of a 2400 AC, version 3                           | [hassio-zendure-restapi #4](https://github.com/windsurf/hassio-zendure-restapi/issues/4), fixture   |
| `minSoc`, `socSet` in tenths of a percent                     | zenSDK #85, both reports                                                                            |
| At rest with a backup load: `gridInputPower` = `gridOffPower` | zenSDK #115 (2400 AC+)                                                                              |
| `gridOffPower` includes the losses while converting           | zenSDK #65 (2400 AC): they land in the house's consumption, as wanted                               |
| `gridOffPower` negative with an inverter on the socket        | Zendure-HA `manager.py`, Gielz1986's package. Not seen in a report                                  |
| Level 0 without packs at full power                           | hassio-zendure-restapi #60 (2400 AC)                                                                |
| Fields removed between firmwares 2.0.4 and 2.0.5              | zenSDK #109 (2400 AC+): none of those read here                                                     |
| `acMode` with undocumented values                             | zenSDK #77 (2400 AC+): not read                                                                     |
| The API answers every 10 s while HEMS regulates the battery   | hassio-zendure-restapi #46 (2400 AC+)                                                               |
| Dropped connections, HTTP 431                                 | Omnibattery `drivers/zendure.py`                                                                    |

The fixtures are those two reports with made-up serial numbers. No line of code comes from these projects.

## Contract with Sowel

- `battery_power` exists from Sowel 1.109.0. The category `battery_level` replaces `home_battery_level` in 1.110.0 (core spec 271), hence `sowelVersion`.
- The core binds by category; the keys are free.
- `updateDeviceData` marks the device online, so a failed read must never call it.
- The only setting written is `integration.zendure.last_serial`.
