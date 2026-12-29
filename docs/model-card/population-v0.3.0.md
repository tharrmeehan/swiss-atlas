# Population model card · Swiss Atlas 0.3.0

**Use:** explore how a fictional weekday can move the balance between residents and people present in a commune. Compare the results with published aggregates. Do not use the model for crowd counts, individual inference, traffic forecasts, service planning or policy decisions.

Model `1.0`, seed `20241231`, national build `daefc362`. [Manifest and complete results](../../apps/web/public/data/population.json) · [inputs, editions and rights](../data-sources.md#population) · [build checks](../../data/reports/build.json) · [sensitivity runs](../../data/reports/population-sensitivity.json).

## Who is represented

The FSO permanent resident population on 31 December 2024 was 9,051,029. The household tables cover 8,861,257 of them. We exclude 189,772 people outside private households, including residents of institutions. There is no inbound population of tourists or commuters living abroad. The model covers all 2,110 communes and 26 cantons on the map of 1 January 2026. Older tables move by official FSO numbers, including 148 correspondences for mergers and renumberings. No name matching, proportional splits or unmatched home zones.

| Unit | Fictional records | Sum of weights, rounded | Official reference |
|---|---:|---:|---:|
| Private households | 83,929 | 4,063,615 | 4,063,044 |
| Members | 191,334 | 8,861,256 | 8,861,257 |
| Weekday trips, counting returns | 569,430 | 26,384,870 | No comparable census |

A household of three with weight 50 contributes 50 households and 150 people. If one member makes two trips they contribute 100 trips. They do not establish that 50 people really made the same trip. A few records can dominate small zones. Household records range from 3 to 4,228 per commune. Weights range from 0.86 to 79.83, median 49.99. The weight concentration measure `(sum w)² / sum(w²)` is 81,717 households. It is not a count of independent observations.

**Privacy:** all inputs are aggregates or public geography. There are no private diaries, individual register rows, names, addresses, employers, exact birthdays, sensitive traits or observed trajectories. An apparent match to a real household would be coincidental. Do not link the rows to people. No formal differential privacy guarantee is made.

## From the register to households

1. Read STATPOP households by size and residents by age. Use separately published totals for official counts. Suppression is not zero: the FSO hides counts of 1–3. Use 2 as a modelling assumption in 440 household and 118 age cells. Never recover a cell by subtracting other cells from a total. Exclude 14,121 hidden joint cells from comparison. Missing required communes, empty margins and non-positive reference totals stop synthesis.
2. Convert sizes 1–5 into person totals and use the separate person count for size 6+. Scale all size totals in a commune together to match published residents. Scale age totals to the same denominator. Fit the national age-by-size pattern to these two margins by alternating row and column scaling (iterative proportional fitting). A child under 15 cannot live alone in the model, although 373 appear in that national cell. Zeros in the starting support stay zero. The largest remaining age discrepancy before sampling was 9.97 × 10⁻⁸ of a commune's residents; the gate is below 0.001.
3. For each supported commune and size, draw `max(1, round(households / 50))` records. For 6+, divide a rounded total number of members across the records as evenly as possible, minimum six each. Use one weight per stratum: scaled persons divided by sampled members, rounded to thousandths. Round fitted age counts with a seeded offset. Give every household at least one member aged 15+, group similar ages and put children preferentially with adults of typical parenting age. No child had to be replaced to fill a household. Members are not assigned kinship or shared itineraries.
4. The seed and step name give the key for SplitMix64 draws. Household and member keys include the official commune, size class and row. Stratified assignments order members by a keyed draw and allocate by cumulative weight. Changing the seed changes age rounding, assignments and days, not the size targets. A smaller geography preserves the homes but changes opportunities and calibration. Rebuild IDs depend on source hashes, profile, model version, assumptions and seed. Bump the model version when changing generation rules.

## Roles and destinations

Use the 2024 structural survey by canton and age. Scale commute and study counts to modelled residents aged 15+ in each canton. The intersection of the published work and education groups gives working students. Assumed age shares for study are 83%, 14%, 3% across 15–24, 25–34 and 35–44; for working students 90%, 10%, 0%. Employment at 65+ is concentrated in 65–74. A worker without a regular commute has no modelled workplace trip; home time does not identify remote work. The cantonal child age mix divides under-15s into pupils aged 4–14 and younger children who stay home.

**Work.** Draw from the December 2020 FSO employee matrix, normalised within each home commune. It has 76,216 harmonised pairs for 4,279,437 employees, including 1,471,789 in the same commune, 263,730 with only a canton of work and 20,086 outside or unknown. Employee locations are a proxy for commuters' workplaces. The universes and years differ. Never turn a hidden destination into a named commune. Of weighted model commuters, 93.47% have a named work commune; about 241,092 do not. The primary assignment persists on days off.

**Other destinations.** Pupils attend locally. For older students, errands and leisure, a destination's weight is its 2024 service jobs times `exp(−β × km)`, normalised over destinations from each origin. Jobs proxy opportunities, not seats or vacancies. Fit β by bisection to mean mobility survey distances. In km⁻¹ the fitted values are 0.1083 for younger students, 0.0632 for older ones, 0.2158 for errands and 0.1449 for leisure. The survey's 16–20 and 21+ bands stand in for 15–24 and older students. Errands include business, escort and other trips. Pool total kilometres and trips before computing a mean.

**Distance.** Use settlement-area weighted centres in LV95 from swissTLMRegio, or a point on the commune surface in the 18 communes without mapped settlement. Multiply straight-line distances by 1.3. For a local trip substitute the expected distance between two points in a disc: `128 / (45π) × sqrt(max(settlement km², 0.25) / π)` before applying the same multiplier. For a hidden commune use the job-weighted mean distance to its canton; for an unavailable canton or outside use 25 km. These assumptions give durations, never positions or paths. Mountains, lakes and actual network detours can make them poor estimates.

## From destinations to a weekday

[Generation rules and all parameters](../../pipelines/geo/src/atlas_geo/population/config.py) are also in **How the population is made**. Hourly shares of people travelling by purpose from the 2021 FSO/ARE mobility survey shape times within feasible windows. They are all-day-type occupancy curves, not observed departure rates. Durations start from a survey mean minus 1.2 minutes per survey km, add 1.2 minutes per modelled km and vary with a resident's pace. Minimum duration is one minute. Mean durations need not match the survey.

- Work attendance solves for the weekday work trip rate, allowing lunch trips and working students. It is 81.02% on eligible days. Assumptions include 8% late shifts, 15% half days, a 35% lunch-at-home chance on short regular commutes (up to 15 minutes each way), and a 15% chance of an errand stop on the way back. A commute can end at that stop in the home commune; the local return is then an errand.
- Working students draw a school day 30% of the time. Attendance is 97% for pupils and 85% for older students. Pupils can return home for lunch. No night shifts, overnight stays or previous-day carryover.
- Outing frequencies and purpose shares use weekday trip rates. Assumptions include a 40% evening outing chance after duty, 70% of those for leisure, and typical stays of 45 minutes for errands and 105 for leisure. Older residents' outing propensities use all-week survey figures. The planner left out 602 optional outings for lack of time. It bounds the shift and return together; impossible mandatory trips or overlaps fail validation.

### Time and counting

The same school-term weekday repeats on eligible dates in the timetable, 13 December 2026 to 11 December 2027. `Playback` supplies the instant and local calendar (GTFS Europe/Berlin, same civil time as Switzerland over this period). Weekends, including both daylight-saving changes, and `excludedDates` have no activity estimate. Exclusions cover New Year, Good Friday, Easter Monday, Ascension, Whit Monday, 1 August and 25–26 December when weekdays. They do not model local or school holidays. GTFS journeys beyond 24:00 still use their original service day.

At minute `m`, travel covers `[departure, arrival)` and a stay covers `[arrival, next departure)`. Midnight is home. A person always contributes exactly once to their home commune's activity mix. For presence, count them at their stationary destination only. Named communes plus unnamed canton locations plus unknown/outside plus travellers sum to **8,861,255.999** people before display rounding, with zero tolerance in thousandths. No traveller is placed between zones. The map uses residents or stationary people per km² of land, or `100 × (present / residents − 1)`.

An hourly flow is the sum of weights of departures in `[hour, hour + 1)`, not the number in transit. Each trip touching a selection counts once. There are 83,799 distinct directional pairs over the day, including local and unnamed endpoints. Of 569,430 trips, 216,810 stay within a zone (about 10,164,134 weighted trips); 559,900 have both endpoints named. Arcs and local rings show a ranked subset. Unknown endpoints have no geometry. Filtering does not change the underlying day.

## Evaluation

Thresholds fixed before the first national run: resident error below 0.1%, age shares within 0.5 percentage points, work and education commuter totals within 1%, work, pooled errand and leisure trip rates within 5%. All passed. Municipal weighted absolute percentage errors, `sum(abs(model − reference)) / sum(reference)`, are 0.00020% for residents and 0.0496% for households. Largest absolute commune resident error: 0.9. Individual small cells have no such guarantee.

| Fitted input or diagnostic | Reference | Model |
|---|---:|---:|
| Households with 6+ members | 58,281 | 58,844 |
| Residents aged 45–54, largest age share gap (0.052 pp) | 1,216,958 | 1,212,315 |
| Work commuters, scaled | 3,690,399 | 3,692,223 |
| Education commuters 15+, scaled | 746,557 | 746,607 |
| Work in home commune, matrix scaled by origin | 34.42% | 34.45% |
| Work trips per person aged 6+ | 0.778 | 0.783 |
| Errand trips per person aged 6+ | 1.049 | 1.042 |
| Leisure trips per person aged 6+ | 0.870 | 0.851 |
| Work trip length, also used for time intercept | 14.06 km | 12.50 km |

Survey comparisons for ages 6+ exclude young children and prorate pupil weights by the canton share aged 6–14 among 4–14s. The national series is not an independent validation of individuals. The survey covers the year, including holidays, and domestic travel. The model includes travel to unknown destinations. The matrix and mobility survey date from the pandemic.

| Comparison not directly fitted | Reference | Model |
|---|---:|---:|
| Leave home on a weekday | 85.62% | 87.29% |
| Education trips per person aged 6+ | 0.29 | 0.40 |
| Study in home canton, age 15+ | 78.21% | 73.03% |
| Work in home canton, known canton | 80.40% | 80.52% |
| Mean way to work, 2024 structural survey | 14.04 km | 13.79 km |
| Commutes over 1 through 5 km | 26.20% | 38.67% |
| Travelling at some time in the 20:00 hour | 10.85% | 17.51% |

The 2024 commute length table is separate from the 2020 allocation matrix. Other comparisons share survey respondents or margins with calibration. Similar mean distances conceal too many short commutes. Mean absolute hourly gap is 2.58 points. School travel and evening activity are too high. No observations validate a particular household, local midday population or itinerary.

Half the sum of absolute cell differences divided by reference mass gives a 9.21% gap on published commune age-by-size cells, 2.19% after grouping those cells by canton. The same calculation against origin-scaled work flows gives 14.79%. Small flows often have no sampled representative. Model workplace shares differ from job shares by 7.24%; jobs can include multiple jobs per person and workers from abroad.

**Sensitivity, not confidence intervals.** Three other seeds give mean commutes of 13.76–13.77 km and 566,354–569,591 trip records. Changing detour to 1.2 or 1.4 gives 12.73 or 14.85 km. Moving the evening outing probability to 30% or 50% gives hourly gaps of 2.18 or 3.04 points. Across all 13 runs Zürich at 11:00 ranges from 563,528 to 577,728. These variants were not used to select a better-looking reference day. See [scale costs](../releases/v0.3.0.md#performance).

## Walks

[Method](../architecture/adr-011-walks.md) · [rules and figures](../../apps/web/public/data/walks.json) · network swissTLM3D 2026-02, walking rules 1.

In four communes, some trips of this population also have a way along streets. **They are the same records with the same weights and times.** `population.bin` did not change by a byte when walks were added, so no total, flow or presence depends on them.

| Commune | Resident records | of them walk | Local trips | On foot | Too far | Too short | No place | 5%, median, 95% of the ways |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| Baden | 469 | 46 | 610 | 104 | 397 | 109 | 0 | 589, 971, 2,109 m |
| Winterthur | 2,357 | 254 | 4,611 | 551 | 3,765 | 295 | 0 | 785, 1,424, 2,696 m |
| Zürich | 8,454 | 946 | 20,333 | 2,044 | 17,401 | 888 | 0 | 859, 1,651, 2,946 m |
| Zermatt | 124 | 48 | 365 | 127 | 80 | 144 | 14 | 535, 835, 1,625 m |

- **Not a share of walking.** 11% of these local trips have a way. That follows from places drawn once across the whole commune and from planned times that do not know a means of transport. It says nothing about how many people walk.
- **Too short** means that somebody at a normal pace would arrive long before the plan says so. Such short trips are walked often in reality and are missing here.
- **Pace** is distance divided by planned time, between 0.82 and 1.60 m/s. It is not a property of a person, and slopes are ignored. One way in Baden covers 88 m of height at the same pace as a flat one.
- **Places** are junctions drawn at random among buildings. They are no addresses, and nothing about a real household can be read from them. Residents of one household share a junction because the draw belongs to the household.
- **Not modelled:** waiting at lights, crowds, company, shortcuts across squares and through buildings, walks to a stop, walks across a commune border.
- **Water, forest and settlement** on the map come from a coarser source. At street level a walker on a bridge can appear beside the river.

## Drives

Added in 0.4.0. [Method](../architecture/adr-014-drives.md) · [rules and figures](../../apps/web/public/data/roads.json) · network OpenStreetMap 2026-01-01, driving rules 1.

Residents of Aargau make some of their tours by simulated car. **They are the same records with the same planned times.** `population.bin` did not change, so no total, flow or presence depends on cars.

| Outcome | Trip records | |
|---|---:|---|
| Driven | 9,085 | 3,380 cars, 3,742 drivers |
| On foot | 104 | The walks of Baden |
| Same resident has a walk that day | 79 | |
| Tour leaves the canton | 14,106 | |
| Resident under 25 | 9,762 | |
| Not drawn | 10,692 | Half of the possible tours |
| Car of the household away | 919 | |
| Shorter than 500 m | 411 | |
| Longer than the plan allows | 765 | Wanted a car, got no usable drive |
| No street, no route, too close to the edge | 0 | The same |
| **All** | **45,923** | 15,574 resident records |

- **Not a share of driving.** Who may drive is a chosen rule, and half of the tours are drawn. The mobility survey was not used.
- **Not traffic.** One record is one car. Trips across the border of the canton, residents under 25, goods, through traffic and commuters from elsewhere are missing.
- **Distances** are those of the network between random streets of two communes: 1.1, 6.7 and 25.9 km at 5, 50 and 95%. **Durations** are modelled: 2.5, 10.8 and 28.5 minutes.
- **Waiting at the destination** fills the plan: 2.8, 8.7 and 26.3 minutes. The plan does not know the means of transport, and its minutes were made for all of them.
- **Places** are random points on public streets, and are no addresses.
- **The run with a limit** shows how waiting works. Its number is made up.

## Browser data dictionary

`population.bin` is a gzip member using the [timetable column layout](../architecture/adr-006-playback-data-and-rendering.md). Rows nest by contiguous counts. Prefix sums give each parent's first child and exclusive end. IDs are zero-based row numbers qualified by `buildId`, not personal identifiers. `Synth-` is a display prefix. No record ID is stable across different builds.

| Row | Columns | Meaning |
|---|---|---|
| Commune | `zoneNumber`, `zoneLon`, `zoneLat` | FSO number in ascending order; exported centre in 10⁻⁵ degrees WGS84, not an address |
| Commune | `zoneResidents`, `zoneHouseholds`, `zoneRecords` | Published private household residents and households; number of fictional households |
| Household | `householdSize`, `householdWeight` | Member count; expansion in thousandths of a household, also inherited by each member and trip |
| Person | `personAge`, `personRole`, `personWork`, `personEducation`, `personTrips` | Age band and role indices; primary zone indices, signed −1 when not applicable; number of trips |
| Trip | `tripDeparture`, `tripMinutes`, `tripZone`, `tripActivity`, `tripPurpose` | Local minute from midnight, duration in minutes, destination index, activity after arrival, purpose including on returns. Origin is previous destination or home |

After the named communes come 26 unnamed zones in canton number order, then one unknown/outside zone. The binary header identifies the build and number of unnamed cantons. `population.json` gives codebooks, dates, profile, counts, seed, parameters, rules, source IDs, fit measures, hourly profiles and nine control sums in thousandths. See [catalog](../../apps/web/public/data/catalog.json) for source versions and artifact hashes and [source manifest](../../data/manifests/sources.json) for input hashes. Trips in `population.bin` have no route, mode, passenger count or vehicle.

`walks-*.bin` uses the same layout. `tripRow` lists every local trip of the commune by its row in `population.bin`, `tripStatus` its outcome in the order of `statuses` in `walks.json`. Each walked trip has one entry in `walkWay`: twice the row of the way, plus one when it is walked from end to start. A way has `wayLines` entries in `wayLine`, coded the same way, and its length in `wayDecimetres`. Each line has a kind, 16 bytes of swissTLM3D UUID, and its shape in 10⁻⁶ degrees.

`roads.bin` lists segments (`segment*`, `limit*`, `time*` per direction, 0 for "not mapped" and "not allowed"), shapes of the used ones, every trip of the region (`tripRow`, `tripStatus` in the order of `statuses`), one `journey*` entry per driven trip in the order of the trips, `carHousehold`, and the waiting of the second run (`wait*`). `roads-HH.bin` lists the journeys of two hours with `routeEdges` entries each in `edge`: twice the segment, plus one against its drawing. `routeBegin` and `routeEnd` say where the first edge is joined and the last one left, in thousandths in the direction of travel. `edgeLost` is the wait at the end of an edge in milliseconds.
