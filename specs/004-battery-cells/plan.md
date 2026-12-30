# Plan: spec 004

- [x] `report.ts`: the packs
- [x] `battery-session.ts`: a level per pack declared
- [x] Simulated battery: cells, a gauge that lies, its own charge
- [x] README, changelog, index
- [ ] Release 0.3.0, once the core that knows the category is out
- [ ] An evening on the real battery (AC5)

## Test plan

| Module        | Scenario                                                             | Expected                                |
| ------------- | -------------------------------------------------------------------- | --------------------------------------- |
| `report`      | The three real reports                                               | The readings of the architecture        |
| `report`      | Current while discharging, charging, at rest                         | Negative, positive, 0                   |
| `report`      | Two packs                                                            | Extremes, sum, a level each, declared   |
| `report`      | No pack, zeros, text, one current missing                            | Not published, the power still is       |
| `report`      | A `socLimit` nobody documented                                       | `other`                                 |
| Core, by hand | The plugin on the simulated battery, with a gauge 12 points too high | Eased, stopped, and its own charge said |
