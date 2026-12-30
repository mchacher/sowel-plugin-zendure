# Spec 004: what the battery's cells say

**Status**: implemented 2026-12-30
**Core side**: spec 275 of `mchacher/sowel`

## Context

On 2026-12-30 a real 2400 AC+ told 10 % and was empty: its level fell to 0 % at rest, then it charged itself from the grid. The level is an estimate. The voltage of the lowest cell is a measurement, and it falls when the battery is nearly empty. The core needs it to ease the discharge, and wants every reading that explains the battery next to it.

## Requirements

### FR1: The cells

- `cell_voltage_min` and `cell_voltage_max`, in volts to the hundredth, category `battery_cell_voltage`: the lowest and the highest cell of all the packs. One weak cell is what stops a battery.
- In every report, at the same time as the power: a voltage means something only next to the power of the same instant.

### FR2: What explains them

All `generic`: `pack_voltage`, `pack_current` (positive while charging), `cell_temperature` (the warmest pack), `level_limit` (`none`, `full`, `empty`, `other`), `awake`, `fault_level`, and `pack_<n>_level` with two packs or more.

### FR3: Nothing invented

- No pack in the report, or a value that cannot be one: the reading is not published. A cell is between 1 and 5 V, the packs between 10 and 100 V.
- One current missing among several packs: no sum.
- `derateFlag`, `chargeAvailPower` and `dischargeAvailPower` are not published: nobody knows what they mean.

## Non-goals

- Any decision on these values: it belongs to the core.
- The settings of the battery, its calibration time included (`batCalTime`, 60 on the maintainer's).

## Acceptance criteria

- [x] AC1. The three real reports give the readings of the table in the architecture.
- [x] AC2. Current times voltage is the power the packs give, sign included, on two real reports.
- [x] AC3. Two packs: extreme cells, warmest, sum of the currents, a level each.
- [x] AC4. A report without packs keeps its power and gives none of these.
- [ ] AC5. On the real battery, an evening of discharge: the lowest cell sinks with the power, and the current is negative.
