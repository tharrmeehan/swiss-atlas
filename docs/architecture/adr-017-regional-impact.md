# ADR 17: Regional impact

**Status:** accepted for 0.7.0. The definitions of all numbers are in the [method note](regional-impact.md).

## Context

Scenario Lab answers what happens to single riders when a train is canceled. It does not say which places become harder to reach, how delays spread over origins, or what the trips emit. Three questions look alike and must not be mixed: what somebody *could* do, what the synthetic residents *do*, and what their trips *emit*.

## Decisions

1. **Reach and trips are separate data.** A reach table has one row per origin and destination, a list of trips one entry per demand. They share an experiment id and are never joined. A search takes no seat, changes no plan and emits nothing.

2. **Exact search in the browser instead of tables made in advance.** One scan over all train connections of the day in order of departure (Connection Scan) finds the earliest arrival at every station, with any number of changes. It takes 0.2 ms for about 25,000 connections. The brief asked for summaries made offline. They would only fit scenarios somebody thought of before, and would be larger than the timetable the search reads. Because the scan is complete, "not within 60 minutes" is a result and not the end of a candidate list.

3. **A worker does it.** Building the day takes a quarter of a second. The worker looks for a newer question after every origin and then drops the old one. The page ignores answers to questions it no longer asks.

4. **Station to station, trains only.** Walking networks exist in four communes and do not cover both ends of the pilot. Walks from homes would have to be invented. The profile therefore starts and ends on the platform and says so. The results describe access from a station, not from the homes around it.

5. **The inventory is the station areas of the day.** Every Swiss station of the federal stops register where a scheduled train of the baseline lets passengers off, by national number. It is fixed for both runs, so a station that loses all its trains stays in it. Stations abroad are used for changing trains, but are not counted.

6. **Unknown is a state of its own.** Every table holds the arrival and how far the search has proven its answer. A threshold is decided by either. A destination that is undecided in one run is left out of both.

7. **Trips keep the partition of Scenario Lab** and the group they had in the baseline. A median covers completed pairs only.

8. **One emission factor, made from two published cells.** The Federal Office of Transport publishes the emissions of passenger rail and its passenger kilometres in one workbook with open terms. The pipeline divides them and keeps both cells in the register. Factors for buses, trams and boats could be made the same way. They are left out until a scenario can use them.

9. **Compared are completed pairs with every leg known.** Lost trips stand beside the total. Otherwise the best scenario for the climate would be one in which nobody arrives.

10. **The fictional example is part of the app.** It passes the same reader, reducers and page, is marked as invented and on no map. Its expected results are kept apart, in `tests/impact/golden.ts`.

## Considered and rejected

- **mobitool factors** (EnergieSchweiz, PSI). They separate kinds of trains, but count the whole life cycle. Their page names a copyright and, as far as we read it, no terms of reuse.
- **SBB's own figure**, 0.13 g per passenger-km for 2024. It covers SBB only, and the pages of the report that we read state no terms of reuse. See the [method note](regional-impact.md#the-factor-and-its-limits) for the difference.
- **Areas around stations as circles.** They would claim access that nobody checked.
- **Weighted estimates.** The weights of the sample restore the population, not the riders of single trains. Counts are shown as sampled.

## Consequences

- A delay, an extra train or work from home is analysed the same way, without further data. A road closure is not, because it changes no train.
- The search needs the national rail timetable, which playback loads anyway. Opening the analysis costs 122 kB of code and 2 kB of factors.
- With one factor for all trains, a change in CO₂e can only come from longer or shorter ways.
