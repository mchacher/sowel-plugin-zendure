# CLAUDE.md

Guidance for Claude Code (and any AI agent) working on `sowel-plugin-zendure`. Same method as the Sowel core: spec with gates, feature branch, tests, agent review, PR, explicit merge approval.

## What this is

A Sowel **integration plugin** that reads one Zendure SolarFlow battery over its local HTTP API and publishes it for the core's `home_battery` type (core spec 258). Its owner can also let Sowel set its power (spec 003, core spec 273).

| You want to know...                      | Read this                                                                           |
| ---------------------------------------- | ----------------------------------------------------------------------------------- |
| What it does and why                     | `specs/001-solarflow-battery/spec.md`                                               |
| How it is commanded, and the lease       | `specs/003-battery-commands/spec.md`                                                |
| Where each fact about the API comes from | `architecture.md` of specs 001 and 003                                              |
| What Sowel expects from a battery        | `mchacher/sowel`: `docs/technical/plugin-development.md`, `specs/258-home-battery/` |
| Every feature specified here             | [docs/specs-index.md](docs/specs-index.md), CI-gated                                |

The core is expected as a sibling directory (`../sowel`).

## Non-negotiable rules

- **Read-only unless its owner says otherwise.** With "Let Sowel command the battery" off, the default, the only request is `GET /properties/report`. With it on, one more: `POST /properties/write`, with `acMode`, `inputLimit`, `outputLimit` and `smartMode`, and nothing else ever. Not the ceilings, not the level limits, not the grid standard: they belong to the Zendure app.
- **Only on an order of Sowel, or to end one.** The plugin writes a setpoint it was asked for, or the rest that ends it. It decides no power.
- **Never leave the battery on a setpoint.** It has no watchdog. A setpoint is a lease of 60 s, and every way out of it (silence, stop, crash, switch turned off) ends with the battery at rest. A rest is checked, and always comes before Sowel steps aside.
- **Never two different writes within 2 s**: the battery loses the second one.
- **Never test against a real battery** without its owner in front of it. The simulated one is `npm run simulate`.
- **`battery_power` is the balance at the battery's plug**, not the packs' power. Changing the formula breaks the house's consumption in Sowel. The balance tests in `report.test.ts` hold it.
- **Never repeat an old power.** A read that fails publishes nothing.
- **A field whose meaning is not established is not published.** Its evidence goes in `architecture.md`.
- **Never throw** from a timer. `refresh` and `executeOrder` are the exceptions: their caller needs the error.
- **No serial number** in a fixture, a test, a log line or an issue.
- **Local only.** No Zendure cloud, no MQTT.

## Tech

Node 24, TypeScript strict, ESM (`NodeNext`), no runtime dependency. Vitest, ESLint, Prettier. `console.*` is an error outside `src/tools/`: use the injected logger, structured context first.

```bash
npm run validate        # exactly what CI runs
npx vitest run <file>
```

## Git workflow

- Feature branches (`feat/`, `fix/`, `docs/`), conventional commits. Scopes: `client`, `report`, `session`, `devices`, `manifest`, `ci`.
- **Never merge a PR without explicit user approval.**
- **Never add `Co-Authored-By: Claude` lines.**
- A new `specs/NNN-name/` folder has `spec.md`, `architecture.md`, `plan.md` and a row in the index.
- A release bumps `package.json` **and** `manifest.json`, then the registry hash in the core (core spec 089). See the `zendure-release` skill.
