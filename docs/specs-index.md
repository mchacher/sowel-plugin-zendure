# Specs index: sowel-plugin-zendure

Every feature specified in this repository, one row each, newest last. A CI check (`scripts/check-specs-index.sh`) fails a pull request that creates a `specs/NNN-name/` folder without its row here.

Status: 📝 Draft, 🚧 In progress, ✅ Shipped

| #   | Title                                          | Status | Summary                                                                                                                                                                         |
| --- | ---------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 001 | SolarFlow battery, read over the local network | 🚧     | One SolarFlow 2400 AC or AC+ read every 10 s over HTTP and published for the core's `home_battery` type: power at its plug, level, extras. Read-only, no cloud.                 |
| 002 | Recording a battery during its trial           | 📝     | `npm run record -- <ip>` reads a battery for 48 h without Sowel: every reading in a file, one masked report per situation, and a summary with the energy and the offline count. |
