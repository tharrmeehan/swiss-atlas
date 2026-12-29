# Swiss Atlas

An interactive map of Switzerland in which public transport moves by the official timetable. Trains, trams, buses, boats and cableways, every day of the timetable year, on a map built from open federal geodata. A second view shows where a fictional population spends a weekday, down to single residents walking through four towns. A third one lets some of them drive simulated cars through the canton of Aargau.

![Switzerland at 07:42 on a Wednesday, with 4,700 scheduled vehicles](docs/images/national-motion.webp)

**This is scheduled playback, not live tracking.** Vehicles are where the timetable plans them to be. Their positions are calculated between two stops and never measured. Delays and cancellations are not included.

## What you can do

- Play, pause, step and seek through any day from 13 December 2026 to 11 December 2027, at up to 300 times normal speed.
- Click a vehicle to see its line, stops, planned times and route, and let the map follow it.
- See lines in their published colours, with a sign that names the line. Or colour vehicles by means of transport, category, operator, or whether they move.
- Open a station or stop to see planned departures and arrivals at the simulated time.
- Explore 26 cantons, 2,110 communes, the rail and tram network, 1,803 railway stations, lakes, rivers and land cover.
- Zoom in to every mapped street and footpath in the country, 258,383 km.
- Search in several languages and spellings. `Zuerich`, `Coire` and `ZH` all work.
- Share a link to the exact place, moment and journey.
- See for every day how many trips are drawn, and how many are not.

![A train from Brig to Basel with its route, line colour and stops](docs/images/journey.webp)

## Colours of lines

![Trams and buses in Zürich in the colours of their lines](docs/images/line-colours.webp)

Tram 4 in Zürich is dark blue because the Zürcher Verkehrsverbund publishes that value, not because somebody chose it here. Click a vehicle to see the exact values and their source, or open **All lines and their colours** to search all 3,293 lines.

**There is no complete source.** Measured by scheduled trips, 18% have an official colour, 19% one from a list kept by volunteers, and 64% have none, among them the S-Bahn Zürich. Those are drawn in a dull colour with an outlined sign. A line whose name fits several lines gets no colour instead of a likely one. [How it is decided](docs/architecture/adr-012-line-colours.md).

## The fictional population

![Change against residents on a weekday morning, with trips between communes](docs/images/population-national.webp)

Open **Population** in the panel. 191,334 fictional residents stand for about 8.9 million people in private households. Try Wednesday 13 January 2027 at 07:42, search for Winterthur and compare it with 11:00. Weekends and listed holidays have no activity estimates.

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

![A simulated car on its way from Mägenwil to Baden, with route, times and driver](docs/images/roads-driver.webp)

Open **Roads** and press **Follow a driver**. Some residents of Aargau make their tours of the day by car, there and back, on roads with their one-way streets, turn bans and barriers.

- Follow a car, see its route and driver, and jump to the return trip.
- Click a road to see how many simulated cars used each direction in the last 15 minutes.
- Compare free roads with a second run in which cars queue at the Baregg tunnel.

**This is not traffic.** Neither cars nor drivers exist, a random half of the possible tours is driven, and the limit at the tunnel is made up to show how waiting works. [How it is decided](docs/architecture/adr-014-drives.md).

![Cars per road at 17:30 between Aarau and Zürich](docs/images/roads-region.webp)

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
pnpm data:build    # downloads 4.1 GB once, then builds in about 6 minutes
pnpm data:test     # runs the pipeline offline on a small extract
```

The build stops when a check fails, for example when a commune is missing or populations do not add up to the canton totals. The last good data stays in place. Results are in [`data/reports/build.json`](data/reports/build.json).

After installing the Pixi environment, run `pixi run atlas-geo build --fixture` in `pipelines/geo` to build a two-canton test extract offline without replacing the national files. See the [runbook](docs/releases/v0.4.0.md#run-it) to open it.

Some files are replaced by their publisher from time to time, the timetable about twice a week. The build then reports a checksum mismatch. Review the edition and its terms before accepting a new checksum.

## How it is built

React, TypeScript, Vite and MapLibre GL JS in the browser. Python with GeoPandas, Shapely, Polars, Numba, pyosmium and tippecanoe at build time. The result is a folder of static files; there is no server, database, account or API key.

- [Architecture](docs/architecture/overview.md) and decisions
- [Data sources and licences](docs/data-sources.md)
- [Streets, paths and walks](docs/architecture/spatial-environment.md)
- [Roads and simulated cars](docs/architecture/roads.md)
- [Model card of the population](docs/model-card/population-v0.3.0.md)
- [Release notes, measurements and runbook](docs/releases/v0.4.0.md)
- [Roadmap](docs/roadmap.md)

![Zürich in the morning with departures from the main station](docs/images/zurich-departures.webp)

## Data

© swisstopo; Federal Office of Transport FOT; Federal Statistical Office FSO; Federal Office for Spatial Development ARE; data.sbb.ch; opentransportdata.swiss; Zürcher Verkehrsverbund; Träwelling; Wikidata; OpenStreetMap contributors. All sources allow reuse and redistribution, most on the condition that they are named. If you publish a copy, keep the attribution line on the map and refresh the timetable regularly, as its [terms](docs/data-sources.md#the-timetable) ask.

Swiss Atlas is an independent project and not affiliated with any of these organisations.

## Licence

The code is available under the [MIT licence](LICENSE). The roads for simulated cars, `roads*` in the data folder, are derived from OpenStreetMap and stay under the [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/). The licence of the code does not cover the map data in `apps/web/public/data`, `data/fixtures` and `data/snapshots`: those files stay under the [terms of their publishers](docs/data-sources.md). The typeface Instrument Sans is licensed under the SIL Open Font License.
