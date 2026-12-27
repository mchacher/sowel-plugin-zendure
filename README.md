# Sowel plugin: Zendure

Reads a Zendure SolarFlow battery over your **local network** and publishes it to [Sowel](https://docs.sowel.org) as a **home battery**: its power, positive while charging, and its level. No cloud account, no MQTT broker.

Sowel only reads. The battery keeps being regulated by Zendure's own HEMS.

## Models

| Model              | Status                                                                         |
| ------------------ | ------------------------------------------------------------------------------ |
| SolarFlow 2400 AC+ | Written from a real report, not yet checked on the author's battery            |
| SolarFlow 2400 AC  | Written from a real report                                                     |
| Other SolarFlow    | Read, with a warning. Panels plugged into the battery itself are not published |

Hyper 2000, Hub 1200 and 2000, AIO 2400 and Ace 1500 have no local API.

## Setup

1. **Switch the local API on.** It is off by default. In the Zendure app, add **HEMS**, then close the app. HEMS can keep running: that is what regulates the battery.
2. **Reserve the battery's IP address** on your router.
3. **Check it answers**: `curl http://<ip>/properties/report` returns JSON.
4. In Sowel, open **Integrations**, **Zendure (local)**, and enter the address.
5. Create a **Home battery** equipment from the device that appears. Power and level bind by themselves.
6. **Check the direction once**: while the battery charges, Sowel says "Charging".

Many Home Assistant guides ask to switch HEMS off. That is for tools that command the battery. This one does not.

Leave the battery its internet access: owners of other SolarFlow models report restarts every few minutes without it.

## What it publishes

| Reading                  | Unit | Notes                                                                                            |
| ------------------------ | ---- | ------------------------------------------------------------------------------------------------ |
| `battery_power`          | W    | At the battery's plug, positive while charging. May differ from the app by the conversion losses |
| `battery_level`          | %    |                                                                                                  |
| `pack_power`             | W    | The battery packs alone, closer to what the app shows                                            |
| `backup_power`           | W    | What the backup socket takes. Negative if an inverter feeds it                                   |
| `min_level`, `max_level` | %    | The limits set in the app                                                                        |
| `calibrating`            |      | The battery is calibrating its level and charges on its own                                      |
| `temperature`, `rssi`    |      | Enclosure temperature, Wi-Fi signal                                                              |

The battery goes offline in Sowel after 60 to 90 s without an answer. The integration's page then says what to check.

The device is named after the battery's serial number, which therefore appears in Sowel's logs: mask it before sharing them.

## Development

```bash
npm install
npm run validate          # what CI runs
npm run probe -- <ip>     # what the plugin reads on a battery, serial numbers masked
```

Several batteries, per-pack readings and commands are not covered. The reasons, and where each fact about the API comes from, are in [specs/001-solarflow-battery](specs/001-solarflow-battery/spec.md).

## Thanks

To the authors of [hassio-zendure-restapi](https://github.com/windsurf/hassio-zendure-restapi), [Omnibattery](https://github.com/ffunes/Omnibattery), [Zendure-HA-zenSDK](https://github.com/Gielz1986/Zendure-HA-zenSDK) and [Zendure-HA](https://github.com/Zendure/Zendure-HA), and to their users, whose reports describe how the API really behaves.

## License

AGPL-3.0, like Sowel.
