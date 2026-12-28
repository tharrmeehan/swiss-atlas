# Swiss Atlas

An interactive map of Switzerland in which public transport moves by the official timetable. Trains, trams, buses, boats and cableways, every day of the timetable year, on a map built from open federal geodata.

![Switzerland at 07:42 on a Wednesday, with 4,700 scheduled vehicles](docs/images/national-motion.webp)

**This is scheduled playback, not live tracking.** Vehicles are where the timetable plans them to be. Their positions are calculated between two stops and never measured. Delays and cancellations are not included.

## What you can do

- Play, pause, step and seek through any day from 13 December 2026 to 11 December 2027, at up to 300 times normal speed.
- Click a vehicle to see its line, stops, planned times and route, and let the map follow it.
- Open a station or stop to see planned departures and arrivals at the simulated time.
- Explore 26 cantons, 2,110 communes, the rail and tram network, 1,803 railway stations, major roads, lakes, rivers and land cover.
- Search in several languages and spellings. `Zuerich`, `Coire` and `ZH` all work.
- Share a link to the exact place, moment and journey.
- See for every day how many trips are drawn, and how many are not.

![A train from Solothurn to Thun with its route and stops](docs/images/journey.webp)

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
pnpm data:build    # downloads 3.3 GB once, then builds in about 2 minutes
pnpm data:test     # runs the pipeline offline on a small extract
```

The build stops when a check fails, for example when a commune is missing or populations do not add up to the canton totals. The last good data stays in place. Results are in [`data/reports/build.json`](data/reports/build.json).

Three files are replaced by their publisher from time to time, the timetable about twice a week. The build then reports a checksum mismatch and names the command that accepts the new edition.

## How it is built

React, TypeScript, Vite and MapLibre GL JS in the browser. Python with GeoPandas, Shapely, Polars, Numba and tippecanoe at build time. The result is a folder of static files; there is no server, database, account or API key.

- [Architecture](docs/architecture/overview.md) and decisions
- [Data sources and licences](docs/data-sources.md)
- [Release notes, measurements and runbook](docs/releases/v0.2.0.md)
- [Roadmap](docs/roadmap.md)

![Zürich in the morning with departures from the main station](docs/images/zurich-morning.webp)

## Data

© swisstopo; Federal Office of Transport FOT; Federal Statistical Office FSO; data.sbb.ch; opentransportdata.swiss; Wikidata. All sources allow reuse and redistribution, most on the condition that they are named. If you publish a copy, keep the attribution line on the map and refresh the timetable regularly, as its [terms](docs/data-sources.md#the-timetable) ask.

Swiss Atlas is an independent project and not affiliated with any of these organisations.

## Licence

The code is available under the [MIT licence](LICENSE). It does not cover the map data in `apps/web/public/data`, `data/fixtures` and `data/snapshots`: those files stay under the [terms of their publishers](docs/data-sources.md). The typeface Instrument Sans is licensed under the SIL Open Font License.
