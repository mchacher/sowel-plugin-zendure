# Sowel plugin: Zendure

Reads a Zendure SolarFlow battery over your **local network** and publishes it to [Sowel](https://docs.sowel.org) as a **home battery**: its power, positive while charging, and its level. No cloud account, no MQTT broker.

Sowel only reads, and the battery keeps being regulated by Zendure's own HEMS. If you prefer, [Sowel can command it](#let-sowel-command-the-battery).

## Models

| Model              | Status                                                                         |
| ------------------ | ------------------------------------------------------------------------------ |
| SolarFlow 2400 AC+ | Written from a real report, not yet checked on the author's battery            |
| SolarFlow 2400 AC  | Written from a real report                                                     |
| Other SolarFlow    | Read, with a warning. Panels plugged into the battery itself are not published |

Hyper 2000, Hub 1200 and 2000, AIO 2400 and Ace 1500 have no local API.

## Setup

1. **Switch the local API on.** It is off by default. In the Zendure app, add **HEMS**, then close the app. HEMS can keep running as long as Sowel only reads: that is what regulates the battery.
2. **Reserve the battery's IP address** on your router.
3. **Check it answers**: `curl http://<ip>/properties/report` returns JSON.
4. In Sowel, open **Integrations**, **Zendure (local)**, and enter the address.
5. Create a **Home battery** equipment from the device that appears. Power and level bind by themselves.
6. **Check the direction once**: while the battery charges, Sowel says "Charging".

Many Home Assistant guides ask to switch HEMS off. That is for tools that command the battery. Leave it on as long as Sowel only reads.

Leave the battery its internet access: owners of other SolarFlow models report restarts every few minutes without it.

## Let Sowel command the battery

The option is in Sowel, off by default: **Administration > Solar installation**. It needs Sowel 1.111.0. The plugin has no setting for it, and writes nothing to the battery until Sowel sends a power.

1. In the Zendure app, remove the battery from HEMS ("Add to HEMS" off on its page). The local API stays on, and Zendure's own plan no longer moves the battery.
2. Still in the app, check the **country**, the **safe power setting** and the **minimum level**. On a real 2400 AC+, leaving HEMS had moved them: France to Germany, 900 to 2400 W, 10 to 5 %. Sowel never changes them, and never goes beyond the safe power.
3. In Sowel, turn the option on.

What to expect:

- Sowel sets one power, to charge or to discharge. It never changes the battery's own settings.
- The battery goes back to rest when Sowel stops, when the plugin stops, or after 60 s without a new setpoint. **If the machine running Sowel loses power or freezes, the battery keeps its last power** until Sowel is back, or until its minimum or maximum level.
- If something else commands the battery, Sowel tries twice, steps aside for 5 minutes, and says so on the integration's page. The usual cause is "Add to HEMS", which an app or firmware update can switch back on.
- With an appliance on the backup socket, a charge may give nothing to the battery (seen by an owner of a 2400 AC+).

To give the battery back to Zendure, turn the option off in Sowel first, then "Add to HEMS" on in the app.

## What it publishes

| Reading                                   | Unit | Notes                                                                                            |
| ----------------------------------------- | ---- | ------------------------------------------------------------------------------------------------ |
| `battery_power`                           | W    | At the battery's plug, positive while charging. May differ from the app by the conversion losses |
| `battery_level`                           | %    |                                                                                                  |
| `pack_power`                              | W    | The battery packs alone, closer to what the app shows                                            |
| `backup_power`                            | W    | What the backup socket takes. Negative if an inverter feeds it                                   |
| `min_level`, `max_level`                  | %    | The limits set in the app                                                                        |
| `battery_setpoint`                        | W    | The power the battery was asked for, whoever asked                                               |
| `max_charge_power`, `max_discharge_power` | W    | The ceilings set in the app                                                                      |
| `cell_voltage_min`, `cell_voltage_max`    | V    | The lowest and the highest cell of all the packs. Sowel eases the discharge on the lowest one    |
| `pack_voltage`, `pack_current`            | V, A | The packs, positive while charging                                                               |
| `cell_temperature`                        | °C   | The warmest pack                                                                                 |
| `level_limit`                             |      | `none`, `full`, `empty` or `other`: whether the battery is at one of its own limits              |
| `awake`, `fault_level`                    |      | The states of its electronics, as it gives them                                                  |
| `pack_1_level`, `pack_2_level`...         | %    | With two packs or more                                                                           |
| `calibrating`                             |      | The battery is calibrating its level and charges on its own                                      |
| `temperature`, `rssi`                     |      | Enclosure temperature, Wi-Fi signal                                                              |

The battery goes offline in Sowel after 60 to 90 s without an answer. The integration's page then says what to check.

The device is named after the battery's serial number, which therefore appears in Sowel's logs: mask it before sharing them.

## Development

```bash
npm install
npm run validate          # what CI runs
npm run probe -- <ip>     # what the plugin reads on a battery, serial numbers masked
npm run simulate          # a battery that exists only in memory, on 127.0.0.1:18080
```

Several batteries are not covered. The reasons, and where each fact about the API comes from, are in [specs/001-solarflow-battery](specs/001-solarflow-battery/spec.md), [specs/003-battery-commands](specs/003-battery-commands/spec.md) and [specs/004-battery-cells](specs/004-battery-cells/spec.md).

## Thanks

To the authors of [hassio-zendure-restapi](https://github.com/windsurf/hassio-zendure-restapi), [Omnibattery](https://github.com/ffunes/Omnibattery), [Zendure-HA-zenSDK](https://github.com/Gielz1986/Zendure-HA-zenSDK) and [Zendure-HA](https://github.com/Zendure/Zendure-HA), and to their users, whose reports describe how the API really behaves.

## License

AGPL-3.0, like Sowel.
