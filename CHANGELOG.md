# Changelog

All notable changes to this plugin. Versions follow semver; the registry in `mchacher/sowel` carries the SHA256 of each released tarball.

## v0.3.0

**What the battery's cells say** (spec 004). Needs Sowel 1.112.0, which eases the discharge when the lowest cell stays low, and keeps every report a year.

- New readings: the lowest and the highest cell, voltage and current of the packs, temperature of the cells, whether the battery is at one of its limits, its wake and fault states, and the level of each pack with two or more.
- Nothing changes in the orders. A battery already in Sowel gets its cells by itself when Sowel runs it.

## v0.2.0

**Sowel can command the battery** (beta), when its owner turns the option on in Sowel: Administration > Solar installation. Needs Sowel 1.111.0. Off, the plugin only reads, as before.

- One power, to charge or to discharge, within what the battery accepts. The battery's own settings are never changed.
- The battery goes to rest when Sowel or the plugin stops, or after 60 s without a new order. If the machine that runs Sowel dies, the battery keeps its last power: see the README.
- Take the battery out of Zendure's HEMS first, and check its safe power and minimum level in the app: leaving HEMS can change them.
- New readings: the power the battery says it was asked (`battery_setpoint`), and its two ceilings (`max_charge_power`, `max_discharge_power`).

Checked by hand on a SolarFlow 2400 AC+ for the orders themselves; the plugin's own commands were tried on a simulated battery only.

## v0.1.0

First version. A Zendure SolarFlow 2400 AC or 2400 AC+ in Sowel, read over the local network, for the home battery equipment, from Sowel 1.110.0 (spec 001). The Connections page presents it in English and in French, with what to do first in the Zendure app.

**Beta**: written from real reports published by owners and tested against a simulated battery, not yet checked on a real one. Compare the power with the Zendure app when you install it.
