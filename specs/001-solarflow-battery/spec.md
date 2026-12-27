# Spec 001: SolarFlow battery, read over the local network

**Status**: approved 2026-12-27, implemented, check on the real battery pending
**Core side**: [spec 258](https://github.com/mchacher/sowel/tree/main/specs/258-home-battery) (home battery), issue [#1593](https://github.com/mchacher/sowel/issues/1593)

## Context

Sowel has a `home_battery` equipment type since core spec 258: a signed power, a level, no order. It needs a plugin per maker. The first battery is a Zendure SolarFlow 2400 AC+.

Zendure opens a local HTTP API on the SolarFlow range ([zenSDK](https://github.com/Zendure/zenSDK)). Several Home Assistant integrations use it, and their issues say where it misbehaves. This spec takes the facts from them, not their code.

## Goals

1. The battery appears in Sowel as a device that a `home_battery` equipment binds by itself.
2. The house's consumption stays right to the watt with the battery's own losses and its backup socket.
3. Local only: no cloud account, no broker.

## Non-goals

- **Commanding the battery.** Core spec 258 is read-only. Zendure's HEMS regulates the battery; a second controller fights it, and writes wear the flash. The plugin only ever sends `GET /properties/report`.
- **Panels plugged into the battery** (SolarFlow 800, 2400 Pro, Mix Pro). Their sun is not published; a warning says so. The 2400 AC and AC+ have no such input.
- **The second backup port** of the 3000 and 4000 Mix (`gridOffPower2`), **several batteries**, **per-pack readings**.
- **Discovery by mDNS**: multicast does not reach a container on Docker's default network.
- **Zendure's meters** (3CT, P1).

## Functional requirements

### FR1: Settings

`host` (required): the battery's IP address, a host name, `host:port`, or a pasted `http://…` address. `poll_interval`: 10 s by default, 5 to 20. Sowel needs the power at least once a minute: at 20 s, a read lost after its 8 s still leaves the next one in time.

### FR2: The power

```
battery_power = gridInputPower − outputHomePower − gridOffPower
```

This is what crosses the battery's own plug, less what its backup socket takes. Positive while charging. Sowel computes `house = grid + solar − battery`, and only this value makes it exact:

| Situation                                   | In   | Out | Backup | `battery_power` |
| ------------------------------------------- | ---- | --- | ------ | --------------- |
| Charging                                    | 1500 | 0   | 0      | 1500            |
| Discharging                                 | 0    | 700 | 0      | −700            |
| At rest, the grid feeds the backup socket   | 98   | 0   | 98     | 0               |
| The battery feeds the backup socket         | 0    | 0   | 120    | −120            |
| An inverter on the backup socket charges it | 0    | 0   | −500   | 500             |

Most integrations publish the packs' power (`outputPackPower − packInputPower`) instead. It leaves the conversion losses out and misses the backup socket. It is published as `pack_power`, to compare with the Zendure app.

### FR3: The other readings

| Key             | Category             | Source                         |
| --------------- | -------------------- | ------------------------------ |
| `battery_level` | `home_battery_level` | `electricLevel`                |
| `temperature`   | `temperature_device` | `hyperTmp`, tenths of a kelvin |
| `pack_power`    | `generic`            | see FR2                        |
| `backup_power`  | `generic`            | `gridOffPower`, when sent      |
| `min_level`     | `generic`            | `minSoc`, tenths of a percent  |
| `max_level`     | `generic`            | `socSet`, tenths of a percent  |
| `calibrating`   | `generic`            | `socStatus`                    |
| `rssi`          | `rssi`               | `rssi`                         |

- A power that is missing, not a number, negative where it cannot be, or beyond 10 kW makes the whole report unusable: it counts as no answer.
- **A level of 0 without any pack is not a level.** At full power some units send that for up to an hour. The level is then left out and Sowel keeps the last one.
- Any other implausible value is left out alone.
- `faultLevel` is not published: it reads 1 on a healthy battery at rest, and its values are not documented.

### FR4: Polling and silence

- The power is published at every read, even unchanged, even at rest.
- One request at a time, on a connection of its own, given up after 8 s. A dropped connection or an HTTP 431 is tried once more after 0.5 s.
- **The battery goes offline at the first read that fails 60 s or more after the last good one**, so between 60 and 90 s of silence. One lost Wi-Fi request is common and changes nothing. During that time nothing is published: an old power is never repeated. Sowel counts an offline battery's last power for two minutes at most.
- The serial number is kept in the plugin's settings, so a battery that died while Sowel was stopped is declared offline too.
- Stopping the plugin puts the battery offline.

### FR5: Identity

The device is `Zendure <serial>`: a new IP address changes nothing. It is declared at every read, so a device deleted in Sowel comes back. Sowel's own logs carry this name, serial number included. Another serial at the same address creates another device, and the previous one goes offline.

### FR6: Saying what is wrong

The status detail (core spec 216) gives the cause and what to check: no answer (address, local API switched on by HEMS), connection refused, a Zendure meter's address instead of the battery's, a report that cannot be read. A model never checked with the plugin is read, with a warning.

## Acceptance criteria

- [x] AC1: a recorded report of a 2400 AC+ and one of a 2400 AC give the right power, level and limits
- [x] AC2: in each situation of FR2, `grid + solar − battery` is what the appliances draw
- [x] AC3: on a real Sowel, the device appears, a `home_battery` equipment binds power and level by itself, and Sowel stores its energy
- [x] AC4: a level of 0 without packs leaves the last level in place
- [x] AC5: 60 s of silence do not put the battery offline, a longer one does, and it comes back by itself
- [x] AC6: the plugin sends nothing but `GET /properties/report`
- [ ] AC7: on the real battery, charging and discharging have the right sign and match the Zendure app and the house's grid meter (see `plan.md`)
- [ ] AC8: 48 h on the real battery without a false offline

## Edge cases

| Case                              | Behaviour                                                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Firmware update                   | About 5 minutes without an answer: offline, then back by itself                                                                       |
| Firmware drops or renames a field | An extra disappears; without a power the battery goes offline and the detail says why                                                 |
| Report cut short                  | Not JSON: a failed read                                                                                                               |
| Calibration                       | The battery charges itself; `calibrating` is true, the power stays right                                                              |
| Trickle charge at rest            | About 20 to 30 W that some firmwares put in the packs without reporting it (zenSDK issue 111): Sowel counts them as house consumption |
| Internet cut                      | Reading still works, but zenSDK issues 46 and 76 report other models restarting every few minutes                                     |
