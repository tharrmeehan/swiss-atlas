# Swiss Atlas

An interactive map of Switzerland in which public transport moves by the official timetable. Trains, trams, buses, boats and cableways, every day of the timetable year, on a map built from open federal geodata. A second view shows where a fictional population spends a weekday, down to single residents walking through four towns. A third one simulates every private car in the country on mapped roads, one car for each car.

![Switzerland at 07:42 on a Wednesday, with 4,700 scheduled vehicles](docs/images/national-motion.webp)

**This is scheduled playback, not live tracking.** Vehicles are where the timetable plans them to be. Their positions are calculated between two stops and never measured. Delays and cancellations are not included.

## What you can do

- Play, pause, step and seek through any day from 13 December 2026 to 11 December 2027, at up to 300 times normal speed.
- Click a vehicle to see its line, stops, planned times and route, and let the map follow it.
- See lines in their published colours, with a sign that names the line. Or colour vehicles by means of transport, category, operator, or whether they move.
- Open a station or stop to see planned departures and arrivals at the simulated time.
- Explore 26 cantons, 2,110 communes, the rail and tram network, 1,803 railway stations, lakes, rivers and land cover.
- Zoom in to every mapped street and footpath in the country, 258,383 km.
- Switch on buildings in 3D, tilt the map and follow a train between the roofs.
- Search in several languages and spellings. `Zuerich`, `Coire` and `ZH` all work.
- Share a link to the exact place, moment and journey.
- See for every day how many trips are drawn, and how many are not.

![A train from Brig to Basel with its route, line colour and stops](docs/images/journey.webp)

## Buildings in 3D

![Zürich main station with buildings and trains](docs/images/buildings-zurich.webp)

Turn on **3D buildings** in the panel, zoom in to a town and press **Tilt map**. The roofs and walls are the federal building models, everywhere in the country and not only in a few prepared places. Vehicles fade behind them, the one you follow does not.

Your browser loads the models directly from swisstopo, and only while the layer is on. The map stays flat: each building has its published height, but slopes between buildings are not shown. Buildings are scenery and change no number in the atlas. [How it is decided](docs/architecture/adr-018-buildings.md).

## Colours of lines

![Trams and buses in Zürich in the colours of their lines](docs/images/line-colours.webp)

Tram 4 in Zürich is dark blue because the Zürcher Verkehrsverbund publishes that value, not because somebody chose it here. Click a vehicle to see the exact values and their source, or open **All lines and their colours** to search all 3,293 lines.

**There is no complete source.** Measured by scheduled trips, 18% have an official colour, 19% one from a list kept by volunteers, and 64% have none, among them the S-Bahn Zürich. Those are drawn in a dull colour with an outlined sign. A line whose name fits several lines gets no colour instead of a likely one. [How it is decided](docs/architecture/adr-012-line-colours.md).

## The fictional population

![Change against residents on a weekday morning, with trips between communes](docs/images/population-national.webp)

Open **Population** in the panel. 191,485 sampled residents stand on the map for the 8.9 million fictional people in private households (4.06 million households, modelled one to one). Try Wednesday 13 January 2027 at 07:42, search for Winterthur and compare it with 11:00. Weekends and listed holidays have no activity estimates.

- See where they are at any minute of a weekday, on the same clock as the timetable.
- Compare how many people are present in a commune with how many live there.
- Show trips between communes by hour and purpose.
- Open a commune, then a fictional resident with household and plan of the day.
- Read how the model is made, how well it fits, and what it leaves out.

**None of these people exists.** Homes, jobs and trips are drawn at random from tables about whole communes. The view shows an estimate, not a count, and no trip belongs to a real person or a particular train. Details are in the [model card](docs/model-card/population-v0.3.0.md).

![A commune with published, modelled and present people](docs/images/population-commune.webp)

## Fictional walkers

![A fictional resident on the way through Baden, with way, times and distance](docs/images/walk-baden.webp)

Zoom in to Baden, Winterthur, Zürich or Zermatt in the population view, or press **Random walker**. Some residents make a trip that fits on foot. They walk it at the time their plan says, along streets and paths of the official landscape model.

- See the way, its length, the planned times and the pace that follows from them.
- Follow a walker, change the speed, or jump to the next walk.
- Read why the other trips have no way.

Walkers are the same fictional residents that the view already counts, not additional ones. Both ends of a walk are street junctions drawn at random, never an address. Positions are estimated.

![Fictional walkers in Zürich at 16:42](docs/images/walk-zurich.webp)

## Simulated cars

![Simulated cars across Switzerland at 17:44, with 314,237 cars on the road](docs/images/cars-country.webp)

Open **Roads** and press **Follow a driver** (or **Busiest minute of the day**). Across all 2,110 communes, 3.5 million fictional drivers make 10.1 million weekday drives in 3.0 million private cars on 70,543 km of OpenStreetMap roads, with one-way streets, turn bans, barriers, lanes and traffic signals.

- Follow any car, see its route, driver, planned and driven times, and jump to the resident's day.
- Colour roads by simulated cars per hour and direction, or by average wait in jams.
- Click a road to see its counts per direction and, where a federal counter stands, the 2025 ASTRA comparison beside it.
- Switch between **With jams** and **Free roads** on the same cars, starts and routes.

**This is simulated, not live traffic.** Neither cars nor drivers exist. Driver shares are fitted to the 2021 mobility survey and never tuned to traffic counts; at 205 federal counting stations the model reaches 70% of counted passenger cars overall, missing foreign cars, deliveries, taxis and through traffic. [How it is decided](docs/architecture/adr-015-every-car.md).

![Jams in the Zürich region at 17:44 in dark mode](docs/images/cars-jams.webp)

The car files (`apps/web/public/data/full/`, 307 MB) are too large for Git and are created by `pnpm data:build`. Without that folder the atlas still runs and says that cars are not part of that copy.

## Scenario Lab

![Canceling morning peak S19 #19925 in Scenario Lab with ghost baseline and solid replacement route](docs/images/scenario-cancel.webp)

Open **Scenarios** in the panel to run hypothetical, advance-notice disruption experiments in the Baden–Mägenwil–Zürich corridor on Wednesday `2027-01-13` — directly in the static web app, with zero backend services.

- **Cancel a departure** or **delay a service** (uniform shift or intermediate stop hold) and watch affected synthetic commuters replan direct or 1-transfer connections, with missed transfers and rejected alternatives explained.
- **Close a directed road segment** over a half-open `[start, end)` window for private cars only, leaving reverse traffic, buses and footpaths open.
- Toggle **Baseline / Scenario / Difference** on the synchronized map and clock: dashed ghost lines show the former route beside the replacement in its published line colour.
- Export and re-import versioned scenario JSON (see [`data/examples/scenario-baden-s19-cancel.json`](data/examples/scenario-baden-s19-cancel.json)), export formula-safe paired CSV outcomes, and **Reset** in one click without mutating the baseline.

### Regional impact

![Stations that can no longer be reached from Baden within 30 minutes](docs/images/impact-reach.webp)

After a run, press **Regional impact**. The map stays where it is and answers three questions about the canceled train:

- **Reach:** which station areas are within 15, 30, 45 or 60 minutes by train, before and after. Pick a station that is lost to see the former way, the missed train and the next arrival.
- **Travelers:** where trips are lost or arrive later, and whose. A lost trip has no delay and is counted separately.
- **CO₂e:** a share of the emissions of the railways, leg by leg from distance to grams, with a [factor](docs/architecture/regional-impact.md#the-factor-and-its-limits) made from federal figures.

If the S19 at 06:53 is canceled, 11 instead of 24 station areas are within half an hour of Baden. Aggregates can be exported with everything needed to repeat them. [How it is calculated](docs/architecture/regional-impact.md).

**These are hypothetical modelled responses, not predictions.** See [ADR 16](docs/architecture/adr-016-scenario-lab.md) and the [v0.6.0 release notes](docs/releases/v0.6.0.md).

## Run it

You need Node 24 or newer and [pnpm](https://pnpm.io). The map data is part of the repository.

```bash
pnpm install
pnpm dev
```

To check a production build, run `pnpm build` and `pnpm preview`.

## Rebuild the data

You need [Pixi](https://pixi.sh). It installs Python, GDAL and tippecanoe in the project folder.

```bash
pnpm data:build    # downloads 4.1 GB once, then builds in about 1 h 40 min (full national cars)
pnpm data:test     # runs the pipeline offline on a small extract
```

The build stops when a check fails, for example when a commune is missing or populations do not add up to the canton totals. The last good data stays in place. Results are in [`data/reports/build.json`](data/reports/build.json).

After installing the Pixi environment, run `pixi run atlas-geo build --fixture` in `pipelines/geo` to build a two-canton test extract offline without replacing the national files. See the [runbook](docs/releases/v0.5.0.md#run-it) to open it.

Some files are replaced by their publisher from time to time, the timetable about twice a week. The build then reports a checksum mismatch. Review the edition and its terms before accepting a new checksum.

## How it is built

React, TypeScript, Vite and MapLibre GL JS in the browser. Python with GeoPandas, Shapely, Polars, Numba, pyosmium and tippecanoe at build time. The result is a folder of static files; there is no server, database, account or API key.

- [Architecture](docs/architecture/overview.md) and decisions
- [Data sources and licences](docs/data-sources.md)
- [Streets, paths and walks](docs/architecture/spatial-environment.md)
- [Roads and simulated cars](docs/architecture/roads.md)
- [Model card of the population](docs/model-card/population-v0.3.0.md)
- [Scenario Lab decisions (ADR 16)](docs/architecture/adr-016-scenario-lab.md)
- [Regional impact: method](docs/architecture/regional-impact.md) and [decisions (ADR 17)](docs/architecture/adr-017-regional-impact.md)
- [Buildings in 3D (ADR 18)](docs/architecture/adr-018-buildings.md)
- [Release notes, measurements and runbook](docs/releases/v0.8.0.md)
- [Roadmap](docs/roadmap.md)

![Zürich in the morning with departures from the main station](docs/images/zurich-departures.webp)

## Data

© swisstopo; Federal Office of Transport FOT; Federal Statistical Office FSO; Federal Office for Spatial Development ARE; data.sbb.ch; opentransportdata.swiss; Zürcher Verkehrsverbund; Träwelling; Wikidata; OpenStreetMap contributors. All sources allow reuse and redistribution, most on the condition that they are named. If you publish a copy, keep the attribution line on the map and refresh the timetable regularly, as its [terms](docs/data-sources.md#the-timetable) ask.

Swiss Atlas is an independent project and not affiliated with any of these organisations.

## Licence

The code is available under the [MIT licence](LICENSE). The simulated car files (`apps/web/public/data/full/`, generated outside Git) and the OpenStreetMap test extract in `data/fixtures` are derived from OpenStreetMap and stay under the [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/). The licence of the code does not cover the map data in `apps/web/public/data`, `data/fixtures` and `data/snapshots`: those files stay under the [terms of their publishers](docs/data-sources.md). The typeface Instrument Sans is licensed under the SIL Open Font License.
