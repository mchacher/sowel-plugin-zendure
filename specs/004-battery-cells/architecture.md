# Architecture: spec 004

`readPacks` in `src/report.ts`, pure like the rest of the file. `dataOf(report)` adds the level of each pack to `DATA`, only with two or more. The session declares it at each read, as before: a pack added later appears by itself.

| Published                              | From                          | Unit in the report          | Evidence                                                                                                                 |
| -------------------------------------- | ----------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `cell_voltage_min`, `cell_voltage_max` | `packData[].minVol`, `maxVol` | hundredths of V             | 312 and 314 at 800 W and 15 %, 321 at 200 W and 63 %, 322 at rest and 7 %                                                |
| `pack_voltage`                         | `properties.BatVolt`          | hundredths of V             | 4692: 15 cells of 3.13 V                                                                                                 |
| `pack_current`                         | `packData[].batcur`           | tenths of A, 16 bits signed | 65362 is -17.4 A: times 46.92 V, 816 W, the `power` of the same pack while it gave 800 W. 65491 is -4.5 A: 217 W for 216 |
| `cell_temperature`                     | `packData[].maxTemp`          | tenths of K                 | 3041 is 31 °C, the enclosure at 34 °C                                                                                    |
| `level_limit`                          | `properties.socLimit`         | 0, 1, 2                     | 2 on a battery at its minimum level                                                                                      |
| `awake`                                | `properties.smartMode`        | 0, 1                        | spec 003                                                                                                                 |
| `fault_level`                          | `properties.faultLevel`       | number                      | 0 on the three reports; given as it is                                                                                   |
| `pack_<n>_level`                       | `packData[].socLevel`         | %                           |                                                                                                                          |

A current read while charging was not seen yet: the sign comes from the two reports above (AC5).

The simulated battery follows the voltage curve of an iron phosphate cell, sags with the power, can lie about its level (`gaugeError`), and charges itself at 730 W up to 7 % when it is really empty.
