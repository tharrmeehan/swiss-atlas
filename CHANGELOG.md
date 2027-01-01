# Changelog

## 0.8.0: Buildings in 3D

### Added

- **3D buildings** anywhere in Switzerland, as a layer that is off by default: roofs and walls of the federal building models, loaded from swisstopo around the place you look at.
- **Tilt map** and **Return to 2D** beside the zoom buttons. Place, zoom, direction, time and the selected journey stay as they are.
- Three levels of detail: Performance, Balanced and High. When the map no longer moves smoothly, buildings are simplified by themselves and recover later.
- Trains, buses, walkers and cars fade behind buildings. What you selected or follow stays in full view.
- A notice on the map says why there are no buildings: too far away, none published here, or a failure, with a button to try again.
- Links contain the buildings, their detail and the angle of the map. Older links work as before.

### Changed

- The selected direction of a road with simulated cars is drawn above the other selections.

### Known limits

- The map stays flat. Every building stands on it with its own height, but a slope between two houses is not shown.
- Buildings need a connection to `3d.geo.admin.ch`. The first look at a region loads a list of 1 to 13 MB before the first roof.
- There is one level of detail in the source, so buildings appear from zoom 15 on, or 14.5 with High.

## 0.7.0: Regional impact

### Added

- **Regional impact** of a scenario, on the same map and clock: what a canceled, delayed or extra train means for places, travelers and emissions.
- **Reach:** station areas within 15, 30, 45 or 60 minutes by train from the stations of the corridor, before and after, for any departure minute. Every lost station shows the former way, the missed train and the next arrival.
- **Travelers:** lost trips and delays by origin, mode and hour, down to the paired itineraries of single synthetic riders.
- **CO₂e:** emissions of completed trips, leg by leg, with a factor made from two figures of the Federal Office of Transport. Lost trips are never counted as savings, and what has no number is listed with the reason.
- Export of the shown numbers as CSV and of everything needed to repeat them as JSON. Neither names people or trips.
- A worked example with invented numbers that runs through the same calculations.
- A new source: energy figures of public transport 2020 to 2024 (`emissions.json`). `atlas-geo build --emissions` rebuilds only this file.

### Known limits

- Trains only, from station to station. Walks, buses, trams and boats are missing, so real access is better.
- One departure minute at a time, one average factor for all trains, and no analysis of closed roads.

## 0.6.0: Scenario Lab

### Added

- **Scenario Lab** workspace in the existing map (**Scenarios** tab) for hypothetical, advance-notice disruption experiments in the Baden–Mägenwil–Zürich corridor on `2027-01-13` (works statically even without gitignored `full/`).
- **Three P0 interventions** over an immutable frozen baseline (`20261219:cb9317ac:baden-maegenwil-zurich-rail-v1`):
  - Cancel one scheduled rail departure (`cancel_trip`) with zero scenario boardings and deterministic direct + 1-transfer replanning.
  - Delay one scheduled service (`delay_trip`: +5/+10/+15 min presets, custom 1–360 min, uniform shift or intermediate departure hold preserving arrival and extending dwell) with missed-transfer accounting, newly feasible earlier-arrival detection, and non-mutating playback overrides (`Playback.setDelays`).
  - Close one directed road segment over a half-open `[start, end)` window (`close_road`) for private cars only, preserving reverse edges, turn restrictions, buses and footpaths via time-dependent Dijkstra (`roads.ts`, `pilotRoads.ts`, `network.bin` adapter).
- **Household car reconciliation** (`households.ts`) with deterministic member ordering, transactional tour commit/rollback, orphaned-return rejection, single-active-state verification and monotonic `RunGuard`.
- **Paired ledgers & comparison metrics** (`replan.ts`): exhaustive outcome partitions, strict paired-completion denominators, separate unweighted/weighted summaries, positive delay vs earlier-arrival savings, primary-mode transitions, and bounded-search `unresolved` accounting.
- **Compare, inspect & reproduce:** synchronized **Baseline / Scenario / Difference** toggle with dashed ghost baseline and solid authentic-colour replacement lines (`style.ts`), first-divergence jump, rejected alternatives with reason codes, one-click **Reset**, local versioned JSON export/import round trip (with stale-baseline rejection), formula-safe CSV export, and shipped example [`data/examples/scenario-baden-s19-cancel.json`](data/examples/scenario-baden-s19-cancel.json).
- **P1 service, demand & combined experiments (`ATL-0613`):** explicitly hypothetical extra departures (`add_trip`) that surface earlier-arrival savings for non-exposed riders; deterministic seeded work-from-home demand suppression (`reduce_commute_demand`) tracked separately from stranded travellers (`removed_demand`); combined edits with explicit compatibility/precedence rules, undo/redo/duplicate and non-additive interaction proof; and a second real pilot corridor (`bern-thun-olten-rail-v1`).
- **P2 MATSim export & comparator (`ATL-0614`):** standards-compliant MATSim XML v2/v6 input bundle exporter (`matsim.ts`) and `output_plans.xml` side-by-side comparator with full attribution and explicit separation of exported plans from external JVM execution (`docs/architecture/matsim-comparison.md`).
- **Verification & scaling:** mandatory numerical Fixtures A–D + regressions (`tests/scenarios/fixtures.test.ts`), real published timetable & `network.bin` tests (`published.test.ts`), P1/P2 suite (`p1-p2.test.ts`), and standalone CLI scaling harness (`pnpm --filter @swiss-atlas/web benchmark:scenarios`) verified across `10,000`, `100,000` and `1,000,000` timed events with exact full-vs-indexed digest equality.

### Known limits

- Advance-notice assumption only (`noticePolicy: "advance"`); surprise mid-trip disruptions are out of scope.
- No vehicle capacity limits, real crowding estimates, automatic delay recovery or block-level delay propagation.
- External MATSim execution requires a user-supplied MATSim JAR and JVM (`docs/architecture/matsim-comparison.md`); this repo exports inputs and compares outputs without bundling GPL-2.0 MATSim binaries.

## 0.5.0: Every private car

### Added

- Every private car of Switzerland, one to one: 10,111,669 weekday drives of 3,506,282 fictional drivers in 3,042,111 cars across all 2,110 communes, on 70,543 km of OpenStreetMap roads.
- One-to-one fictional population (model `2.0`): 4,062,988 households and 8,861,723 residents in `full/people.bin`, fetched one commune at a time on demand; `population.bin` keeps the 1-in-50 sample for map totals and colours.
- Driver choice fitted jointly to the 2021 mobility survey by purpose, age, region, kind of commune and distance, constrained by registered private cars per commune.
- Iterative point-queue jams across 12 rounds (3 mode-choice stages × 4 rerouting days), with **With jams** and **Free roads** side by side and road colouring by hourly use or average wait.
- Comparison with 205 federal automatic traffic counting stations (ASTRA 2025) in the road inspector and in "How the cars are made", without fitting the model to them.
- Worker-backed car playback in the browser with hourly shards (`cars-HH.bin`, `use-HH.bin`), `delays.bin`, `network.bin`, `people.bin` and `roads.pmtiles` under `apps/web/public/data/full/` (outside Git, under ODbL 1.0). The atlas works without that folder and says when cars are absent.
- Four new sources: MZMV 2021 car drivers, FSO/ASTRA registered passenger cars (2025), FSO commune typology (2026) and ASTRA automatic traffic counts (2025).

### Changed

- Replaced the Aargau-only pilot and made-up Baregg tunnel limit of 0.4.0 with nationwide one-to-one cars and road capacities derived from lanes and traffic signals.
- Roads are coloured by simulated cars per hour and direction (or by average wait in jams), instead of 15-minute counts.

### Known limits

- Missing from the roads: lorries, vans, taxis, foreign cars, cross-border commuters, through traffic, tours to unnamed communes or abroad, passengers, parking, slopes and weather.
- Waiting cars take no physical space (point queues), so jams do not spill back into upstream roads. Six urban bottlenecks hit the 100-minute published delay cap.
- Only the model weekday. On weekends and holidays nobody drives, and the app says so.
- `apps/web/public/data/full/` (307 MB) is not committed to Git and must be built locally with `pnpm data:build`.

## 0.4.0: Roads

### Added

- A view of simulated cars in the canton of Aargau: 9,085 drives of fictional residents on a weekday, there and back, on the clock of the timetable.
- "Follow a driver": the car on its route, with driver, planned and driven times, distance and the return trip. The resident shows the same drive.
- Roads coloured by the number of simulated cars in the last 15 minutes, for each direction. Click a road for its name, limit, counts and the cars on it.
- A second run in which cars queue at the Baregg tunnel, on the same routes and departures, with a comparison of both.
- "How the cars are made": rules, chosen numbers and what is missing.
- Links that restore the view, the run, a car or a road.
- Roads of OpenStreetMap as a source, with directions, turn bans, barriers, signals and speed limits.

### Changed

- "Map" and "Population" now stand beside "Roads" at the top of the panel.

### Known limits

- Not traffic: half of the possible tours of one canton, one car per record, no goods and no through traffic. Nothing was compared with traffic counts.
- Speeds and times at junctions are chosen values. The limit at the tunnel is made up.
- Roads for destination traffic only, or open at certain times, are not used.
- Only the model weekday. On weekends and holidays nobody drives, and the app says so.

## 0.3.0: Synthetic population

### Added

- A view of a fictional population: 191,334 residents in 83,929 households that stand for the 8.9 million people in private households, in all 2,110 communes.
- Where they are at any minute of a weekday: at home, at work, in education, on errands, at leisure or on the way. It follows the date, slider and speed of the timetable.
- Map colours for residents, people present, change against residents, and people at home, at work, in education or out on errands and leisure.
- Trips between communes by hour and purpose, for the country or one place.
- Published, modelled and present people for every canton and commune.
- Fictional residents with household and plan of the day. Every step of the plan moves the clock.
- "How the population is made": sources, assumptions, fit with the statistics, and what is missing.
- Links that restore the view, its settings and a fictional resident.
- 14 statistical sources, listed under "Data and sources".
- All mapped streets and footpaths of Switzerland, 258,383 km, from zoom 11 on. Large roads come first, paths last. Click one for its name, width class and surface.
- Fictional walkers in Baden, Winterthur, Zürich and Zermatt. Dots follow real streets at the times of their weekday plan.
- "Random walker": picks somebody on the way, shows the way, distance, planned times and pace, and can follow along.
- "Footpaths and tracks" as a layer of its own.
- The map zooms in to single streets.
- Lines in their published colours: vehicles, selected routes, station boards and journeys. Signs name the line on the map as you zoom in.
- "Colour by": published line colour, means of transport, service category, operator, or moving and standing. The choice is part of the link.
- The exact colour values of a line with their source, and a searchable list of all 3,293 lines, also of those without a colour.
- Three sources for colours: the national timetable in HRDF, the timetable of the ZVV, and a community list.

### Changed

- Vehicles show the colour of their line instead of the colour of their mode. "Colour by: Means of transport" brings the old colours back.
- In the population view, the colours of the communes fade at town level and the streets appear.
- The time slider shows the day's activity mix in Population and scheduled services in Map.

### Known limits

- 64% of the scheduled trips have no published colour, among them the S-Bahn Zürich and most regional buses. They are marked, not guessed.
- Most colours of trains come from volunteers, not from the railways.
- One weekday in school term. Weekends and public holidays have no model, and the app says so.
- Commuters from abroad, tourists and residents of institutions are missing.
- Places of work come from December 2020.
- Except for walks in four communes, trips have no route and no means of transport. They are not connected to the scheduled vehicles.
- Only 11% of the trips inside these communes have a walk. This is not the share of people who walk.
- A street on the map may be private or closed. Pavements, crossings and short ways between houses are not in the source.
- At street level, rivers and land cover can sit beside the streets, because they come from a coarser map.
- In small communes a few records stand for everybody.

## 0.2.0: Public transport playback

### Added

- Trains, trams, metro, buses, boats, cableways and funiculars move by the official timetable, for every day from 13 December 2026 to 11 December 2027.
- Playback with date, time slider, single steps and speeds from 1× to 300×. The curve above the slider shows how many trips run through the day.
- Click a vehicle to see its line, operator, stops, planned times and route. The map can follow it.
- Planned departures and arrivals at every station and stop, from the simulated time on. Each entry opens its journey.
- Layer switches per mode, with the number of trips running at the moment.
- Links that restore the moment and the selected journey.
- A coverage table per day: scheduled, drawn, partly drawn, not drawn, on request.

### Changed

- The app opens with the playback running. It waits for you if your system asks for less motion.
- Railway and tram lines are paler while vehicles are shown on them.
- A first visit loads about 7.4 MB instead of 2 MB.
- Rebuilding the data downloads 3.3 GB once instead of 240 MB.

### Known limits

- Positions are calculated from planned times. There are no live positions, delays or cancellations.
- Vehicles take the shortest way along the network between two stops. An express may really use a parallel line.
- Times are whole minutes, so vehicles can look too fast or too slow on short sections.
- Most vehicles disappear at the border, because the networks end there.
- Cableways that only publish an interval are left out.

## 0.1.0: Geospatial foundation

### Added

- National map with cantons, communes, railways, trams, stations, major roads, lakes, rivers, land cover and place names, in a light and a dark style.
- Search across cantons, communes, railway stations, lakes and numbered roads, with other languages, umlaut spellings and tolerance for typing errors.
- Details for every selected place, with source, reference date and a clear note where a value is not published.
- Layer panel that doubles as the legend, population density by commune, and optional terrain relief from swisstopo.
- Links that restore the view, the layers and the selected place.
- Simplified canton map when detailed tiles cannot be loaded, and working search when the browser has no WebGL.
- Reproducible data build from eight pinned sources and 16 automatic checks.

### Known limits

- Roads, lakes and land cover come from a 1:200,000 model and can sit tens of metres away from rail and borders at high zoom.
- Bus, tram, boat and cableway stops can be clicked but not searched.
- A link does not remember a selected rail section or bus stop.
- The rail network is not a tested routing graph.
- Data shows the state of 2026. Several communes merge on 1 January 2027.

### Not included

- Timetables, vehicle positions, routing, simulated residents and any animation. See the [roadmap](docs/roadmap.md).
