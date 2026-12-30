# Specs index: sowel-plugin-zendure

Every feature specified in this repository, one row each, newest last. A CI check (`scripts/check-specs-index.sh`) fails a pull request that creates a `specs/NNN-name/` folder without its row here.

Status: 📝 Draft, 🚧 In progress, ✅ Shipped

| #   | Title                                          | Status | Summary                                                                                                                                                                                                                  |
| --- | ---------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 001 | SolarFlow battery, read over the local network | 🚧     | One SolarFlow 2400 AC or AC+ read every 10 s over HTTP and published for the core's `home_battery` type: power at its plug, level, extras. Read-only, no cloud.                                                          |
| 003 | Let Sowel command the battery                  | 🚧     | One order, a signed power in watts, sent by Sowel once its owner turns the option on there. A lease of 60 s, the rest checked and kept after a power cut, one write every 2 s at most, no fight with another controller. |
| 004 | What the battery's cells say                   | 🚧     | The lowest and highest cell, the packs' voltage, current and temperature, and the states of the electronics, for core spec 275: the stop on a cell's voltage and the recording.                                          |
