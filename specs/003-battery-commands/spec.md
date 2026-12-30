# Spec 003: let Sowel command the battery

**Status**: implemented 2026-12-30, the plugin itself never tried on a real battery
**Core side**: spec 273 of `mchacher/sowel` (regulation of a home battery), written in parallel

## Context

Until now this plugin only reads. Zendure's own plan decides when the battery charges and discharges, and it knows nothing of the rest of the house: the surplus arbiter, the car, the water heater. The core wants to regulate the battery itself. For that it needs one order, a power, and it needs to know what the battery really does with it.

The battery is a poor servant. It loses a command that comes too soon after another, shows a new setpoint late, and **keeps its last setpoint for ever** when nobody speaks to it. This spec is mostly about that.

## Goals

1. One order: a signed power, carried to the battery within its limits.
2. The battery never keeps running on a setpoint of Sowel when Sowel is no longer there to change it.
3. The core sees what the battery holds, not what was asked.
4. Nothing is written for an owner who has not turned the option on in Sowel.

## Non-goals

- **Any decision.** No meter, no tariff, no rule on the level. The plugin carries a power.
- **The battery's settings**: ceilings, minimum and maximum level, grid standard, export. They stay in the Zendure app.
- **Several batteries**, and what is specific to other models.
- **A new release.** The version does not move here.

## Functional requirements

### FR1: The option is Sowel's

The plugin has no switch: Sowel has one, off by default (core spec 273), and two would only leave an owner wondering which one holds. _Maintainer's decision, 2026-12-30: the first version had its own, `command`._

- The order is always declared. Nothing is written until Sowel sends one: `GET /properties/report` stays the only request, as in 0.1.0.
- When the option is turned off, Sowel asks for 0 W and stops renewing: the lease ends as any other.
- The owner first removes the battery from HEMS in the Zendure app ("Add to HEMS" off). The local API stays on, checked on a real battery.
- A Sowel older than spec 273 binds no order of a home battery, so it can never send one.

### FR2: The order

| Key                | Type   | Category            | Unit | Min                | Max              |
| ------------------ | ------ | ------------------- | ---- | ------------------ | ---------------- |
| `battery_setpoint` | number | `set_battery_power` | W    | `-inverseMaxPower` | `chargeMaxLimit` |

- Watts at the battery's plug, positive while charging, like `battery_power`. 0 is rest.
- The bounds are the two ceilings of the last report, declared again at each read. The order is not declared as long as the battery does not give both, and the setpoint it holds.
- A value out of bounds is brought back to the bound, a fraction is rounded, anything but a finite number is refused.
- A few watts are sent as they are. Owners measured 30 W working; nobody measured less.
- `executeOrder` resolves when the battery accepts the request, when it already holds the value, or when a newer value replaced it. It rejects, with a sentence for a person, when the battery refuses, does not answer, or is held by another controller (FR6).
- Before the first report, the order waits for one: the serial number and the ceilings come from it.

### FR3: One write at a time

- One request per setpoint, holding both limits, the direction and `smartMode` together.
- Never less than 2 s between the end of a write and the next one. The newest value wins, those in between are never sent. One exception: a dropped connection or an HTTP 431 is tried once more after 0.5 s, with the very same request, so losing one of the two changes nothing.
- A value the battery already holds is not written.
- `smartMode` is 1 with a setpoint: it stays in RAM and does not wear the flash. It is 0 at rest, so that the battery can sleep.
- Nothing else can be written: the type of a write holds `acMode`, `inputLimit`, `outputLimit` and `smartMode`, and the client copies these four fields only.

### FR4: What the battery holds

`battery_setpoint` (category `battery_setpoint`, W) is read in the battery's own report, commanded or not: `inputLimit` when `acMode` is 1, `-outputLimit` when it is 2, 0 when both limits are 0. With another direction it is left out.

`max_charge_power` and `max_discharge_power` (`generic`, W) are the two ceilings.

A report counts as a proof only when it was **asked** 3 s or more after the last write. An older one, even if it arrives later, is published and only serves to notice another controller (FR6).

While a setpoint is followed, the battery is read every 2.5 s, otherwise at the period of the settings.

### FR5: A setpoint is a lease of 60 s

| Event                                     | What happens                                                                                                                                         |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| An order, even unchanged                  | The lease starts again for 60 s                                                                                                                      |
| 60 s without an order                     | Rest, then the battery is left alone                                                                                                                 |
| The battery is silent when the lease ends | The rest is written when it answers again                                                                                                            |
| The plugin stops                          | A write on its way is cut, and 2 s later the rest is the last word. Lost, it is sent again, three writes in all; then the integration's page says it |
| Sowel dies                                | At the next start the battery is put at rest, unless an order comes first                                                                            |
| Another battery answers at the address    | Nothing is written to either. The first one goes to rest if it comes back                                                                            |

- The serial number of the battery being commanded is kept in the plugin's settings (`commanding`) before the first write, and cleared at the end of its rest, never before: a battery replaced meanwhile stays there beside the new one.
- A rest is checked. The battery loses some writes, so it is written again until a report shows it: three times in a row, then once a minute, for as long as the battery shows a setpoint of Sowel. Sowel lets go at rest, or when three rests in a row were undone by a value it did not write. The last setpoint of Sowel the battery showed stays Sowel's, however many it ignored since; after a crash, so is what it shows first.
- **The rest is written once more after it is shown.** The battery keeps in flash what is written while `smartMode` is 0, and runs it after a power cut. That is the first setpoint of a lease, because `smartMode` is still 0 when it arrives, and not the rest, which arrives while it is 1. Without the second write, a power cut the next day would start the battery again on an old setpoint.
- A 0 held for 15 minutes lets the battery sleep (`smartMode` 0) while the lease goes on. Awake, it draws 20 to 35 W. The next setpoint wakes it. This is not done while something runs on the backup socket.

### FR6: Another controller

If HEMS is still on, it takes the battery back 10 to 14 s after each write. Writing again each time would make the power jump for ever.

A report shows a **takeover** when the battery had shown a setpoint of Sowel and now shows a value Sowel did not write lately.

- First takeover: Sowel takes the battery back **once**, at the next order.
- Second one within 10 minutes, or a setpoint accepted three times and never shown: Sowel **steps aside for 5 minutes**. It writes the rest, refuses the orders with the reason, and shows it in the integration's page. The other controller takes the battery back, and `battery_setpoint` then shows its value, which stays. After 5 minutes the next order tries again; taken back once more, 5 minutes again.

The rest comes first because Sowel cannot always tell: after a restart, the battery may show an old setpoint of Sowel that nobody would end.

These are **not** another controller:

- a write the battery lost: never shown, it is written again by itself, up to three times;
- a full battery that closes the charge, an empty one that closes the discharge, and the small charge (50 W at most) that an empty battery sets by itself;
- a calibration: the battery ignores setpoints, so nothing is judged until it ends;
- a ceiling lowered in the app: the setpoint is compared within the new one.

A battery that restarts comes back on the setpoint of its flash. When it is one of Sowel, the current one is written again by itself.

## Acceptance criteria

- [x] AC1: without an order of Sowel, no write, whatever happens
- [x] AC2: each setpoint is one request with the four fields, within the ceilings
- [x] AC3: never two writes within 2 s, and the newest value wins
- [x] AC4: an unchanged setpoint renews the lease and writes nothing
- [x] AC5: 60 s of silence, a stop and a crash each end with the battery at rest
- [x] AC6: a write on its way when the plugin stops does not win over the rest, whose first write leaves within 4 s
- [x] AC7: with another controller, Sowel takes the battery back once, then steps aside and tries every 5 minutes at most, and says why
- [x] AC8: `battery_setpoint` is always the battery's own
- [ ] AC9: on the real battery, the trial of `plan.md`

## Edge cases

| Case                                     | Behaviour                                                                               |
| ---------------------------------------- | --------------------------------------------------------------------------------------- |
| Battery silent during a lease            | A new value fails after 8 s. An unchanged one fails too once nothing was heard for 30 s |
| Order that fails by a timeout            | The battery may have received it: the lease runs, and ends with a rest                  |
| Full or empty                            | The setpoint is accepted and held, the power stays 0                                    |
| Two orders within 2 s                    | The first is written, the last one follows 2 s later                                    |
| Same value while its write is on its way | One write, both orders get its result                                                   |
| Settings that cannot be saved            | Logged; the command goes on, without the memory of a crash                              |

## Known limits

- **The plugin lives in Sowel's process.** If that process hangs or the machine loses power, nobody ends the lease: the battery keeps its setpoint until Sowel is back, or until its own level limit. The device has no watchdog. Only the ceilings set in the Zendure app bound that.
- **A load on the backup socket can block a charge.** On a 2400 AC+, `smartMode` 1 with a load there sent the grid's power to that load alone, and nothing to the packs. Writing `smartMode` 0 instead would wear the flash at each setpoint, so the plugin does not.
- **A setpoint that changes every 2 s can hide another controller**: its value lasts less than 2 s, between two reads. Sowel writes over it each time, and sees it when the setpoint changes less often.
- **A setpoint may stay in the flash.** If the battery accepts the second write of the rest and ignores it, no report shows it. A power cut later would start the battery on the first setpoint of that lease, and the plugin, which had let go, would not end it. Found by the random test, 1 run in 1,500; never seen on a real battery.
- **The rest at the next start may undo what the owner did meanwhile**: Sowel stopped cleanly, HEMS was switched back on, Sowel started again. The battery gets one rest, and HEMS takes it back.
