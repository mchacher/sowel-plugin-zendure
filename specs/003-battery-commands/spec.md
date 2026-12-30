# Spec 003: let Sowel command the battery

**Status**: implemented 2026-12-30, never tried on a real battery
**Core side**: spec 273 of `mchacher/sowel` (regulation of a home battery), written in parallel

## Context

Until now this plugin only reads. Zendure's own plan decides when the battery charges and discharges, and it knows nothing of the rest of the house: the surplus arbiter, the car, the water heater. The core wants to regulate the battery itself. For that it needs one order, a power, and it needs to know what the battery really does with it.

The battery is a poor servant. It loses a command that comes too soon after another, shows a new setpoint late, and **keeps its last setpoint for ever** when nobody speaks to it. This spec is mostly about that.

## Goals

1. One order: a signed power, carried to the battery within its limits.
2. The battery never keeps running on a setpoint of Sowel when Sowel is no longer there to change it.
3. The core sees what the battery holds, not what was asked.
4. Nothing changes for an owner who does not switch it on.

## Non-goals

- **Any decision.** No meter, no tariff, no rule on the level. The plugin carries a power.
- **The battery's settings**: ceilings, minimum and maximum level, grid standard, export. They stay in the Zendure app.
- **Several batteries**, and what is specific to other models.
- **A new release.** The version does not move here.

## Functional requirements

### FR1: A switch, off by default

"Let Sowel command the battery" (`command`), in the plugin's settings. Off, the order is not declared and nothing is ever written: `GET /properties/report` stays the only request, as in 0.1.0.

- Its text says to switch **"Add to HEMS"** off for the battery first, in the Zendure app. The local API stays on.
- It is read at each use: Sowel does not restart a plugin when a setting is saved.
- Turned off during a lease, the battery goes to rest at the next read, then nothing more is written.
- Off at the start after a crash, nothing is written either: the owner asked for that. The battery may then keep its last setpoint, to change in the app.

### FR2: The order

| Key                | Type   | Category            | Unit | Min                | Max              |
| ------------------ | ------ | ------------------- | ---- | ------------------ | ---------------- |
| `battery_setpoint` | number | `set_battery_power` | W    | `-inverseMaxPower` | `chargeMaxLimit` |

- Watts at the battery's plug, positive while charging, like `battery_power`. 0 is rest.
- The bounds are the two ceilings of the last report, declared again at each read. The order is not declared as long as the battery does not give both.
- A value out of bounds is brought back to the bound, a fraction is rounded, anything but a finite number is refused.
- A few watts are sent as they are. Owners measured 30 W working; nobody measured less.
- `executeOrder` resolves when the battery accepts the request, when it already holds the value, or when a newer value replaced it. It rejects, with a sentence for a person, when the battery refuses, does not answer, or is held by another controller (FR6).
- Before the first report, the order waits for one: the serial number and the ceilings come from it.

### FR3: One write at a time

- One request per setpoint, holding both limits, the direction and `smartMode` together.
- Never less than 2 s between the end of a write and the next one. The newest value wins, those in between are never sent.
- A value the battery already holds is not written.
- `smartMode` is 1 with a setpoint: it stays in RAM and does not wear the flash. It is 0 at rest, so that the battery can sleep.
- Nothing else can be written: the type of a write holds `acMode`, `inputLimit`, `outputLimit` and `smartMode`, and the client copies these four fields only.

### FR4: What the battery holds

`battery_setpoint` (category `battery_setpoint`, W) is read in the battery's own report, commanded or not: `inputLimit` when `acMode` is 1, `-outputLimit` when it is 2, 0 when both limits are 0. With another direction it is left out.

`max_charge_power` and `max_discharge_power` (`generic`, W) are the two ceilings.

A report counts as a proof only when it was **asked** 3 s or more after the last write. An older one, even if it arrives later, is published but judges nothing.

While a setpoint is followed, the battery is read every 2.5 s, otherwise at the period of the settings.

### FR5: A setpoint is a lease of 60 s

| Event                                     | What happens                                                              |
| ----------------------------------------- | ------------------------------------------------------------------------- |
| An order, even unchanged                  | The lease starts again for 60 s                                           |
| 60 s without an order                     | Rest, then the battery is left alone                                      |
| The battery is silent when the lease ends | The rest is written when it answers again                                 |
| The plugin stops                          | A write on its way is cut, and 2 s later the rest is the last word        |
| Sowel dies                                | At the next start the battery is put at rest, unless an order comes first |
| Another battery answers at the address    | Nothing is written to either                                              |

- The serial number of the battery being commanded is kept in the plugin's settings (`commanding`) before the first write, and cleared when a report shows the rest.
- A rest is checked. The battery loses some writes, so it is written up to three times until a report shows it. Then Sowel gives up and says so.
- **The rest is written once more after it is shown.** The battery keeps in flash what is written while `smartMode` is 0, and runs it after a power cut. That is the first setpoint of a lease, because `smartMode` is still 0 when it arrives, and not the rest, which arrives while it is 1. Without the second write, a power cut the next day would start the battery again on an old setpoint.
- A 0 held for 15 minutes lets the battery sleep (`smartMode` 0) while the lease goes on. Awake, it draws 20 to 35 W. The next setpoint wakes it. This is not done while something runs on the backup socket.

### FR6: Another controller

If HEMS is still on, it takes the battery back 10 to 14 s after each write. Writing again each time would make the power jump for ever.

- A value the battery held, then left: Sowel takes it back **once**, at the next order.
- Left a second time within 10 minutes: Sowel **stops writing for 5 minutes**, refuses the orders with the reason, and shows it in the integration's page. `battery_setpoint` then shows the other controller's value, and it stays. After 5 minutes the next order tries again; taken back once more, 5 minutes again.
- A value written three times and never shown counts the same.
- When Sowel steps aside, it writes no rest: the other one commands.

These are **not** another controller:

- a write the battery lost: never shown, it is written again by itself, up to three times;
- a full battery that closes the charge, an empty one that closes the discharge, and the small charge (50 W at most) that an empty battery sets by itself;
- a calibration: the battery ignores setpoints, so nothing is judged until it ends;
- a ceiling lowered in the app: the setpoint is compared within the new one.

A battery that restarts comes back on the setpoint of its flash. That counts as one, and the next order corrects it.

## Acceptance criteria

- [x] AC1: switch off, no order declared and no write, whatever happens
- [x] AC2: each setpoint is one request with the four fields, within the ceilings
- [x] AC3: never two writes within 2 s, and the newest value wins
- [x] AC4: an unchanged setpoint renews the lease and writes nothing
- [x] AC5: 60 s of silence, a stop, a crash and the switch turned off each end with the battery at rest
- [x] AC6: a write on its way when the plugin stops does not win over the rest, and the stop takes less than 4 s
- [x] AC7: with another controller, Sowel writes twice, then once every 5 minutes at most, and says why
- [x] AC8: `battery_setpoint` is always the battery's own
- [ ] AC9: on the real battery, the trial of `plan.md`

## Edge cases

| Case                                     | Behaviour                                                                                          |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Battery silent during a lease            | A new value fails after 8 s. An unchanged one renews the lease; the battery goes offline as before |
| Order that fails by a timeout            | The battery may have received it: the lease runs, and ends with a rest                             |
| Full or empty                            | The setpoint is accepted and held, the power stays 0                                               |
| Two orders within 2 s                    | The first is written, the last one follows 2 s later                                               |
| Same value while its write is on its way | One write, both orders get its result                                                              |
| Settings that cannot be saved            | Logged; the command goes on, without the memory of a crash                                         |

## Known limits

- **The plugin lives in Sowel's process.** If that process hangs or the machine loses power, nobody ends the lease: the battery keeps its setpoint until Sowel is back, or until its own level limit. The device has no watchdog. Only the ceilings set in the Zendure app bound that.
- **A load on the backup socket can block a charge.** On a 2400 AC+, `smartMode` 1 with a load there sent the grid's power to that load alone, and nothing to the packs. Writing `smartMode` 0 instead would wear the flash at each setpoint, so the plugin does not.
- **Setpoints that change every 2 s hide another controller**: no report is ever 3 s older than a write. Sowel then writes over it each time, and sees it at the first pause.
