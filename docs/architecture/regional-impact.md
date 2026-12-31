# Regional impact: method

How the numbers in **Scenarios → Regional impact** are made. The reasons are in [ADR 17](adr-017-regional-impact.md).

## Reach

**Question:** which station areas can somebody reach by train within 15, 30, 45 or 60 minutes, who stands at a station at a given minute?

| | |
|---|---|
| Origins | Stations of the pilot corridor: 12 for Baden – Mägenwil – Zürich, 10 for Bern – Thun – Olten |
| Destinations | 1,677 Swiss station areas with a train on 13 January 2027. The origin itself does not count, which leaves 1,676 |
| Requested departure | When the first changed train leaves its first stop with assigned riders, until the visitor chooses another minute |
| Time | From the requested departure to the arrival, with the wait for the first train |
| Changes | At least 4 minutes at the same station number, as often as it helps. None to stay aboard |
| Trains | All scheduled trains of the country, also those of the evening before that run past midnight. Not those on request |
| Horizon | 3 hours, so that a later arrival can be named |

A destination is **in** when an arrival within the budget was found, **out** when the search is complete up to the budget and found none, and **unknown** otherwise. The limit is exact: 1,800 seconds are within 30 minutes, 1,801 are not.

Counted are the destinations known in both runs:

    lost   = in before and out after
    gained = out before and in after
    change = gained − lost = reachable after − reachable before

**What it does not say.** Two stations with different numbers are two places, also where they lie next to each other, such as Zürich HB and its station of the SZU. Buses, trams, boats and all walks are missing, so real access is better. A train that continues under another number counts as a change. The minute in which the canceled train would have left is a hard one to ask about: whoever arrives later has missed it anyway. Choose another departure to see how the loss depends on it.

## Travelers

**Question:** whose trips change? The trips are those of the synthetic residents in the corridor that Scenario Lab [assigned to trains](adr-016-scenario-lab.md).

| Number | Definition |
|---|---|
| Decided | Trips in both runs whose search came to an end, over all trips in both runs |
| Lost | Completed before and proven impossible after, over decided trips completed before |
| Delay | Arrival after minus arrival before, of completed pairs. Zero and negative values count |
| Median, p95 | Nearest rank: the value at position ⌈share × n⌉ of the sorted delays |
| Later, sum | Sum of the positive delays. The net sum is shown beside it |
| People affected | Different synthetic people with a confirmed change. It must not be added up over origins |

Every trip has exactly one outcome, decided in this order: taken out by the scenario, completed in both, undecided or lost, gained, completed in neither. A lost trip has no arrival, so it has no delay and is not in the median.

Origin, mode and hour are those of the baseline. All numbers are counts of sampled trips. The pilot plans trains only, so nobody switches to a bus or car; the table of modes shows that.

## CO₂e

**Question:** what share of the emissions of the railways falls to the trips that were completed in both runs?

    grams of a leg = kilometres of its checked path × 1.50111 g

Kilometres are measured in the national grid LV95 along the path that playback draws, between boarding and alighting. Paths are thinned by at most 3 metres. A leg without a path, a factor or, for factors per vehicle, a known load has no grams. Its pair is then left out of both sides, and the reason is counted.

The register can also hold factors per vehicle-kilometre. A vehicle then counts once on every segment, and each segment is shared by the people aboard it. Shares are made before anything is filtered, and the total of vehicles is never added to them. The pilot has no such factor; the fictional example does.

### The factor and its limits

| | |
|---|---|
| Source | Federal Office of Transport, [Energiekennzahlen öV 2020–2024](https://www.bav.admin.ch/de/energiekennzahlen-oev), published 10 April 2026 |
| Emissions of passenger rail, 2024 | 0.0345 million tonnes CO₂e, sheet 1, cell U7 |
| Passenger kilometres by rail, 2024 | 22,983 million, sheet 1, cell U27 |
| Factor | 0.0345 ÷ 22,983 = **1.50 g CO₂e per passenger-km** |
| Boundary | Running the trains and producing their energy (well-to-wheel). Not vehicles, tracks or stations |
| Load | Contained, because the emissions are divided by kilometres people really travelled |
| Terms | Opendata OPEN, stated for this file in the [national data catalogue](https://www.i14y.admin.ch/en/catalog/datasets/BAVdata-0031), read on 30 December 2026 |

- **One average.** An S-Bahn uses more energy per passenger than a full long-distance train. The source does not separate their emissions, so a switch between them shows no difference.
- **Three digits.** The published emissions leave about 0.2% open.
- **Another figure exists.** SBB [reports](https://reporting.sbb.ch/en/sustainability) 0.13 g per passenger-km for its own trains in 2024 and 0.08 g in 2025, also well-to-wheel, under the standard EN 16258 and with its own electricity, mostly from hydropower. The federal figure covers all railways and is ten times as high. We could not reconcile the two, so take the level of the totals with care. The kilometres behind them do not depend on it.
- **No savings.** The factor shares out what a year emitted. It does not say what one canceled train saves, or what a longer way of one passenger adds.

## One result, from the source to the page

**Reach.** S19 #19925 is trip 30900 of `transit-rail.bin`, made from the [timetable](../data-sources.md) of 19 December 2026. It leaves Baden at 06:53.

1. Before: S19 06:53 Baden → 07:03 Dietikon, 12 minutes to change, S11 07:15 → 07:19 Schlieren. 07:19 − 06:53 = **26 minutes**, within 30.
2. After: S12 07:17 Baden → 07:34 Schlieren. 07:34 − 06:53 = **41 minutes**, over 30.
3. Schlieren is one of 13 stations that are lost. 24 − 13 = **11**.

**CO₂e.** Resident Synth-5744330 goes from Wettingen to Zürich.

1. Before: S19 06:56, 20.4 km × 1.50 g = **30.6 g**.
2. After: S6 06:54 by way of Regensdorf, 27.1 km × 1.50 g = **40.7 g**.
3. The difference of 10.1 g is most of the +11 g of all 1,493 pairs.

To see it: `pnpm build && pnpm preview`, open `#map=10.7/47.4250/8.3700&t=2027-01-13T06:53`, then **Scenarios → Run scenario → Regional impact → Baden → Show evidence → Schlieren**, and **CO₂e → Wettingen → Show evidence**. **Export manifest** saves the train, the departure, the inventory, the factor and all versions.

To make the factor again:

```sh
cd pipelines/geo
pixi run atlas-geo snapshot-statistics bav-public-transport-2020-2024.csv
pixi run atlas-geo build --emissions
```

## How it is checked

- The [example](../../apps/web/src/features/impact/data/example.json) has results worked out by hand.
- 60 random timetables, with and without a canceled train, against a search that tries every train until nothing improves.
- On the published timetable, never slower than the search of Scenario Lab, and equal where both know the way.
- A scenario that changes nothing gives no difference. A cancellation never adds a destination, and every loss led through the canceled train.
