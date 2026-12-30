# Changelog

All notable changes to this plugin. Versions follow semver; the registry in `mchacher/sowel` carries the SHA256 of each released tarball.

## Unreleased

- **Sowel can command the battery** (spec 003), if you let it: a new setting, "Let Sowel command the battery", off by default. First switch "Add to HEMS" off for the battery in the Zendure app. Sowel then sets the power, within the ceilings of the app, and puts the battery at rest when it stops. Not yet tried on a real battery.
- New readings: the setpoint the battery holds (`battery_setpoint`) and its two ceilings (`max_charge_power`, `max_discharge_power`).

## v0.1.0

First version. A Zendure SolarFlow 2400 AC or 2400 AC+ in Sowel, read over the local network, for the home battery equipment, from Sowel 1.110.0 (spec 001). The Connections page presents it in English and in French, with what to do first in the Zendure app.

**Beta**: written from real reports published by owners and tested against a simulated battery, not yet checked on a real one. Compare the power with the Zendure app when you install it.
