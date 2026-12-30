# Population model card · Swiss Atlas 0.5.0

**Use:** explore how a fictional weekday can move the balance between residents and people present in a commune, and how their private cars share the road network. Compare the results with published aggregates. Do not use the model for crowd counts, individual inference, traffic forecasts, service planning or policy decisions.

Model `2.0`, seed `20241231`, national build `cb9317ac`. [Manifest and complete results](../../apps/web/public/data/population.json) · [inputs, editions and rights](../data-sources.md#population) · [build checks](../../data/reports/build.json) · [sensitivity runs](../../data/reports/population-sensitivity.json).

## Who is represented

The FSO permanent resident population on 31 December 2024 was 9,051,029. The household tables cover 8,861,257 of them. We exclude 189,772 people outside private households, including residents of institutions. There is no inbound population of tourists or commuters living abroad. The model covers all 2,110 communes and 26 cantons on the map of 1 January 2026. Older tables move by official FSO numbers, including 148 correspondences for mergers and renumberings. No name matching, proportional splits or unmatched home zones.

Since 0.5.0 (model `2.0`), the pipeline generates **every private household one to one** (weight 1.0) so that simulated cars share real road capacities ([ADR 15](../architecture/adr-015-every-car.md)). Because the browser cannot hold nine million people at once, `population.bin` keeps a stratified sample of one household in fifty whose weights reproduce the full model on the map, while `full/people.bin` holds everybody for single-person lookups.

| Unit | Full model (weight 1) | Map sample records | Sum of sample weights, rounded | Official reference |
|---|---:|---:|---:|---:|
| Private households | 4,062,988 | 83,929 | 4,063,278 | 4,063,044 |
| Members | 8,861,723 | 191,485 | 8,861,722 | 8,861,257 |
| Weekday trips, counting returns | 26,336,771 | 567,718 | 26,288,023 | No comparable census |

In the map sample, a household of three with weight 50 contributes 50 households and 150 people. If one member makes two trips they contribute 100 trips. They do not establish that 50 people really made the same trip; a few records can still dominate small zones on the map. In the full model (`full/people.bin`) every resident and car is counted once.

**Privacy:** all inputs are aggregates or public geography. There are no private diaries, individual register rows, names, addresses, employers, exact birthdays, sensitive traits or observed trajectories. An apparent match to a real household would be coincidental. Do not link the rows to people. No formal differential privacy guarantee is made.

## From the register to households

1. Read STATPOP households by size and residents by age. Use separately published totals for official counts. Suppression is not zero: the FSO hides counts of 1–3. Use 2 as a modelling assumption in 440 household and 118 age cells. Never recover a cell by subtracting other cells from a total. Exclude 14,121 hidden joint cells from comparison. Missing required communes, empty margins and non-positive reference totals stop synthesis.
2. Convert sizes 1–5 into person totals and use the separate person count for size 6+. Scale all size totals in a commune together to match published residents. Scale age totals to the same denominator. Fit the national age-by-size pattern to these two margins by alternating row and column scaling (iterative proportional fitting). A child under 15 cannot live alone in the model, although 373 appear in that national cell. Zeros in the starting support stay zero. The largest remaining age discrepancy before sampling was 9.97 × 10⁻⁸ of a commune's residents; the gate is below 0.001.
3. Generate one record per household in each supported commune and size (weight 1.0, no fractional scaling). For 6+, divide a rounded total number of members across the households as evenly as possible, minimum six each. Because integer households are not fractionally rescaled where FSO hides cells of 1–3, individual small communes can differ from the published total by up to 11 people (national total 8,861,723 against 8,861,257, +0.005%). Round fitted age counts with a seeded offset, give every household at least one member aged 15+, group similar ages and put children preferentially with adults of typical parenting age. No child had to be replaced to fill a household. Members are not assigned kinship or shared itineraries. For `population.bin`, draw `max(1, round(households / 50))` households at equal steps per commune and size class, keeping each stratum's total modelled people.
4. The seed and step name give the key for SplitMix64 draws. Household and member keys include the official commune, size class and row. Stratified assignments order members by a keyed draw and allocate by cumulative weight. Changing the seed changes age rounding, assignments and days, not the size targets. A smaller geography preserves the homes but changes opportunities and calibration. Rebuild IDs depend on source hashes, profile, model version, assumptions and seed. Bump the model version when changing generation rules.

## Roles and destinations

Use the 2024 structural survey by canton and age. Scale commute and study counts to modelled residents aged 15+ in each canton. The intersection of the published work and education groups gives working students. Assumed age shares for study are 83%, 14%, 3% across 15–24, 25–34 and 35–44; for working students 90%, 10%, 0%. Employment at 65+ is concentrated in 65–74. A worker without a regular commute has no modelled workplace trip; home time does not identify remote work. The cantonal child age mix divides under-15s into pupils aged 4–14 and younger children who stay home.

**Work.** Draw from the December 2020 FSO employee matrix, normalised within each home commune. It has 76,216 harmonised pairs for 4,279,437 employees, including 1,471,789 in the same commune, 263,730 with only a canton of work and 20,086 outside or unknown. Employee locations are a proxy for commuters' workplaces. The universes and years differ. Never turn a hidden destination into a named commune. Of modelled commuters, 93.44% have a named work commune; about 242,000 do not. The primary assignment persists on days off.

**Other destinations.** Pupils attend locally. For older students, errands and leisure, a destination's weight is its 2024 service jobs times `exp(−β × km)`, normalised over destinations from each origin. Jobs proxy opportunities, not seats or vacancies. Fit β by bisection to mean mobility survey distances. In km⁻¹ the fitted values are 0.1083 for younger students, 0.0629 for older ones, 0.2158 for errands and 0.1449 for leisure. The survey's 16–20 and 21+ bands stand in for 15–24 and older students. Errands include business, escort and other trips. Pool total kilometres and trips before computing a mean.

**Distance.** Use settlement-area weighted centres in LV95 from swissTLMRegio, or a point on the commune surface in the 18 communes without mapped settlement. Multiply straight-line distances by 1.3. For a local trip substitute the expected distance between two points in a disc: `128 / (45π) × sqrt(max(settlement km², 0.25) / π)` before applying the same multiplier. For a hidden commune use the job-weighted mean distance to its canton; for an unavailable canton or outside use 25 km. These assumptions give durations, never positions or paths. Mountains, lakes and actual network detours can make them poor estimates.

## From destinations to a weekday

[Generation rules and all parameters](../../pipelines/geo/src/atlas_geo/population/config.py) are also in **How the population is made**. Hourly shares of people travelling by purpose from the 2021 FSO/ARE mobility survey shape times within feasible windows. They are all-day-type occupancy curves, not observed departure rates. Durations start from a survey mean minus 1.2 minutes per survey km, add 1.2 minutes per modelled km and vary with a resident's pace. Minimum duration is one minute. Mean durations need not match the survey.

- Work attendance solves for the weekday work trip rate, allowing lunch trips and working students. It is 81.05% on eligible days. Assumptions include 8% late shifts, 15% half days, a 35% lunch-at-home chance on short regular commutes (up to 15 minutes each way), and a 15% chance of an errand stop on the way back. A commute can end at that stop in the home commune; the local return is then an errand.
- Working students draw a school day 30% of the time. Attendance is 97% for pupils and 85% for older students. Pupils can return home for lunch. No night shifts, overnight stays or previous-day carryover.
- Outing frequencies and purpose shares use weekday trip rates. Assumptions include a 40% evening outing chance after duty, 70% of those for leisure, and typical stays of 45 minutes for errands and 105 for leisure. Older residents' outing propensities use all-week survey figures. The planner left out 26,312 optional outings (out of 26.3 million trips) for lack of time. It bounds the shift and return together; impossible mandatory trips or overlaps fail validation.

### Time and counting

The same school-term weekday repeats on eligible dates in the timetable, 13 December 2026 to 11 December 2027. `Playback` supplies the instant and local calendar (GTFS Europe/Berlin, same civil time as Switzerland over this period). Weekends, including both daylight-saving changes, and `excludedDates` have no activity estimate. Exclusions cover New Year, Good Friday, Easter Monday, Ascension, Whit Monday, 1 August and 25–26 December when weekdays. They do not model local or school holidays. GTFS journeys beyond 24:00 still use their original service day.

At minute `m`, travel covers `[departure, arrival)` and a stay covers `[arrival, next departure)`. Midnight is home. A person always contributes exactly once to their home commune's activity mix. For presence, count them at their stationary destination only. In the map sample, named communes plus unnamed canton locations plus unknown/outside plus travellers sum to **8,861,721.991** people before display rounding, with zero tolerance in thousandths. No traveller is placed between zones. The map uses residents or stationary people per km² of land, or `100 × (present / residents − 1)`.

An hourly flow is the sum of weights of departures in `[hour, hour + 1)`, not the number in transit. Each trip touching a selection counts once. Unknown endpoints have no geometry. Filtering does not change the underlying day.

## Evaluation

Thresholds fixed before the first national run: resident error below 0.1%, age shares within 0.5 percentage points, work and education commuter totals within 1%, work, pooled errand and leisure trip rates within 5%. All passed. Largest absolute commune resident difference: 11.0 people (in small communes with suppressed cells).

| Fitted input or diagnostic | Reference | Model (full) |
|---|---:|---:|
| Households with 6+ members | 58,281 | 58,236 |
| Residents aged 45–54 | 1,216,958 | 1,217,036 |
| Work commuters, scaled | 3,689,566 | 3,691,417 |
| Education commuters 15+, scaled | 746,411 | 746,408 |
| Work in home commune, matrix scaled by origin | 34.39% | 34.39% |
| Work trips per person aged 6+ | 0.778 | 0.784 |
| Errand trips per person aged 6+ | 1.049 | 1.036 |
| Leisure trips per person aged 6+ | 0.870 | 0.850 |
| Work trip length, also used for time intercept | 14.06 km | 12.57 km |

Survey comparisons for ages 6+ exclude young children and prorate pupil weights by the canton share aged 6–14 among 4–14s. The national series is not an independent validation of individuals. The survey covers the year, including holidays, and domestic travel. The model includes travel to unknown destinations. The matrix and mobility survey date from the pandemic.

| Comparison not directly fitted | Reference | Model (full) |
|---|---:|---:|
| Leave home on a weekday | 85.62% | 87.33% |
| Education trips per person aged 6+ | 0.29 | 0.40 |
| Study in home canton, age 15+ | 78.21% | 72.68% |
| Work in home canton, known canton | 80.40% | 80.59% |
| Mean way to work, 2024 structural survey | 14.04 km | 13.78 km |
| Commutes over 1 through 5 km | 26.20% | 38.63% |
| Travelling at some time in the 20:00 hour | 10.85% | 17.52% |

The 2024 commute length table is separate from the 2020 allocation matrix. Other comparisons share survey respondents or margins with calibration. Similar mean distances conceal too many short commutes. School travel and evening activity are too high. No observations validate a particular household, local midday population or itinerary.

With one-to-one households, half the sum of absolute cell differences divided by reference mass drops to **4.29%** on published commune age-by-size cells (from 9.21% in 0.3.0), **1.99%** by canton, and **0.34%** against origin-scaled work flows (from 14.79%). Model workplace shares differ from job shares by 6.50%; jobs can include multiple jobs per person and workers from abroad.

**Sensitivity, not confidence intervals.** Three other seeds give mean commutes of 13.76–13.77 km and 566,354–569,591 trip records. Changing detour to 1.2 or 1.4 gives 12.73 or 14.85 km. Moving the evening outing probability to 30% or 50% gives hourly gaps of 2.18 or 3.04 points. Across all 13 runs Zürich at 11:00 ranges from 563,528 to 577,728. These variants were not used to select a better-looking reference day. See [scale costs](../releases/v0.3.0.md#performance).

## Walks

[Method](../architecture/adr-011-walks.md) · [rules and figures](../../apps/web/public/data/walks.json) · network swissTLM3D 2026-02, walking rules 1.

In four communes, some trips of this population also have a way along streets. **They are the same records with the same weights and times.** `population.bin` did not change by a byte when walks were added, so no total, flow or presence depends on them.

| Commune | Resident records | of them walk | Local trips | On foot | Too far | Too short | No place | 5%, median, 95% of the ways |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| Baden | 469 | 41 | 679 | 95 | 493 | 91 | 0 | 599, 884, 1,832 m |
| Winterthur | 2,357 | 274 | 4,884 | 593 | 3,980 | 311 | 0 | 791, 1,377, 2,790 m |
| Zürich | 8,454 | 861 | 20,296 | 1,856 | 17,625 | 815 | 0 | 924, 1,677, 2,915 m |
| Zermatt | 125 | 52 | 398 | 138 | 82 | 166 | 12 | 604, 823, 1,516 m |

- **Not a share of walking.** 11% of these local trips have a way. That follows from places drawn once across the whole commune and from planned times that do not know a means of transport. It says nothing about how many people walk.
- **Too short** means that somebody at a normal pace would arrive long before the plan says so. Such short trips are walked often in reality and are missing here.
- **Pace** is distance divided by planned time, between 0.82 and 1.60 m/s. It is not a property of a person, and slopes are ignored. One way in Baden covers 88 m of height at the same pace as a flat one.
- **Places** are junctions drawn at random among buildings. They are no addresses, and nothing about a real household can be read from them. Residents of one household share a junction because the draw belongs to the household.
- **Not modelled:** waiting at lights, crowds, company, shortcuts across squares and through buildings, walks to a stop, walks across a commune border.
- **Water, forest and settlement** on the map come from a coarser source. At street level a walker on a bridge can appear beside the river.

## Drives

Replaced in 0.5.0 with every private car of the country, one to one. [Method](../architecture/adr-015-every-car.md) · network OpenStreetMap 2026-01-01, driving rules 2, scenario 2, build `c94c3b13` (generated by `pnpm data:build` into `apps/web/public/data/full/`, outside Git).

Residents across all 2,110 communes make some of their weekday tours by simulated car. **One car stands for one car, and one resident for one resident.** Planned times in `population.bin` do not change, so no population total, flow or presence depends on cars.

| Quantity | Value |
|---|---:|
| Private cars distributed over households | 4,169,886 (75.4% with ≥1, 25.2% with ≥2) |
| Cars driven / drivers on a weekday | 3,042,111 / 3,506,282 |
| Tours driven of possible / total tours | 4,964,537 of 8,328,799 / 13,008,509 |
| Trips driven of all trips | 10,111,669 of 26,336,771 |
| Vehicle-km | 143,549,470 |
| Distances at 5%, 50%, 95% | 1.6, 10.0, 39.9 km |
| Durations at 5%, 50%, 95% | 3.5, 15.1, 45.8 min |
| Peak cars on the road (with jams / free roads) | 314,237 at 17:44 / 279,208 at 17:20 |
| Driving / waiting time on the last round | 2,923,684 h / 332,738 h (11.4% of driving) |
| Drives losing ≥ 1 min in jams | 8.8% (median 0.8 s, p95 4 min 46 s) |
| Arriving later than planned (free / with jams) | 13.7% / 16.4% |

- **Fitted to the mobility survey (MZMV 2021).** Driver choice is fitted jointly to purpose, age, region, kind of commune and distance. Every group with ≥ 20,000 drives stays within the 5% build gate (purpose: work +1.6%, education +1.7%, errand −3.6%, leisure +1.8%; all age, commune and region groups within ±1.0%).
- **Compared with federal traffic counts (ASTRA 2025), never fitted to them.** Across 205 matched of 231 counting stations, modelled weekday counts are **69.9%** of counted passenger cars overall (median station ratio **64.4%**, IQR **44.4%–86.4%**, Pearson correlation **0.838**; morning 74.4%, evening 78.3%). Major domestic corridors such as A1 Wallisellen (102%) and Bern Felsenauviadukt (98%) sit near observed levels, while border crossings and Alpine transit (Kreuzlingen 0.3%, Thayngen 0.9%, Gotthard pass 0%, San Bernardino 3.8%) are far lower because foreign cars, cross-border commuters, deliveries and through traffic are not in the model.
- **Point queues.** Cars wait at road exits up to each road's lane or signal capacity across 12 iterative rounds (3 mode-choice stages × 4 rerouting days). Waiting cars take no physical space, so jams do not spill back into upstream streets. Six central urban bottlenecks (five in Zürich plus Seedammstrasse in Rapperswil) hit the 100-minute published delay cap (`_MOST_MS`).
- **Places** are random points on public streets weighted by nearby buildings, never addresses. **Missing:** lorries, vans, taxis, foreign cars, through traffic, tours to unnamed communes or abroad, passengers, parking, slopes and weather.

## Browser data dictionary

`population.bin` is a gzip member using the [timetable column layout](../architecture/adr-006-playback-data-and-rendering.md). Rows nest by contiguous counts. Prefix sums give each parent's first child and exclusive end. IDs are zero-based person numbers in the full one-to-one population, qualified by `buildId`, not personal identifiers. `Synth-` is a display prefix. No record ID is stable across different builds.

| Row | Columns | Meaning |
|---|---|---|
| Commune | `zoneNumber`, `zoneLon`, `zoneLat` | FSO number in ascending order; exported centre in 10⁻⁵ degrees WGS84, not an address |
| Commune | `zoneResidents`, `zoneHouseholds`, `zoneRecords` | Published private household residents and households; number of sampled households |
| Household | `householdSize`, `householdWeight`, `householdPerson` | Member count; expansion in thousandths of a household; first person's zero-based number in the full model |
| Person | `personAge`, `personRole`, `personWork`, `personEducation`, `personTrips` | Age band and role indices; primary zone indices, signed −1 when not applicable; number of trips |
| Trip | `tripDeparture`, `tripMinutes`, `tripZone`, `tripActivity`, `tripPurpose` | Local minute from midnight, duration in minutes, destination index, activity after arrival, purpose including on returns. Origin is previous destination or home |

After the named communes come 26 unnamed zones in canton number order, then one unknown/outside zone. The binary header identifies the build and number of unnamed cantons. `population.json` gives codebooks, dates, profile, counts, seed, parameters, rules, source IDs, fit measures, hourly profiles and nine control sums in thousandths. See [catalog](../../apps/web/public/data/catalog.json) for source versions and artifact hashes and [source manifest](../../data/manifests/sources.json) for input hashes. Trips in `population.bin` have no route, mode, passenger count or vehicle.

`walks-*.bin` uses the same layout. `tripRow` lists every local trip of the commune by its row in `population.bin`, `tripStatus` its outcome in the order of `statuses` in `walks.json`. Each walked trip has one entry in `walkWay`: twice the row of the way, plus one when it is walked from end to start. A way has `wayLines` entries in `wayLine`, coded the same way, and its length in `wayDecimetres`. Each line has a kind, 16 bytes of swissTLM3D UUID, and its shape in 10⁻⁶ degrees.

`full/` (outside Git, under ODbL 1.0) holds the full one-to-one road simulation: `full.json` (manifest, assumptions, survey fit, station comparison, jam summary, checkpoints and commune byte offsets for `people.bin`), `network.bin` (segments, free travel times, limits, capacities, shapes of used segments and most-frequent turn table), `delays.bin` (average 5-minute waits per delayed directed edge in 100 ms units), `cars-HH.bin` (every drive touching hour `HH` with run-length-coded turns relative to the most-frequent turn), `use-HH.bin` (hourly entries per directed edge), `people.bin` (every resident's household, trips and driven flags, one gzipped chunk per commune fetched by HTTP Range request), and `roads.pmtiles`.

## Scenario Lab

Scenario Lab (v0.6.0, [ADR 16](../architecture/adr-016-scenario-lab.md)) builds hypothetical, **advance-notice** disruption experiments on top of `population.bin` and `transit-rail.bin` without mutating either baseline dataset.

- **Assigned synthetic riders:** Inter-commune sampled trips in the Baden–Mägenwil–Zürich corridor on `2027-01-13` are deterministically matched to direct or 1-transfer rail itineraries (`240 s` minimum interchange, `−10 / +90 min` advance-notice window, hard cutoff at next planned departure). Because vehicle capacities are not modelled, counts are always labelled *assigned synthetic riders*, never occupancy or crowding.
- **Paired accounting:** Every demand record is partitioned once (`completed_both`, `lost_completion`, `gained_completion`, `incomplete_both`, `removed_demand`, `unresolved`). Arrival, elapsed and waiting time deltas are computed strictly over `completed_both` (never assigning zero to incomplete trips), keeping unweighted record counts separate from person expansion weights and never scaling private-car counts by person weights.
- **Not a prediction:** Scenario outputs explain how the deterministic rules respond to one hypothetical edit; they do not predict real Swiss traveller behaviour, mode shift elasticities or live delays.
