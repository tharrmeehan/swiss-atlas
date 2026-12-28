# Swiss Atlas

An interactive map of Switzerland built from open federal geodata: cantons, communes, the railway network and its stations. It is the geographic foundation for a later mobility simulation, *a country in motion*.

![Switzerland with cantons, railways, lakes and land cover](docs/images/national-light.webp)

Version 0.1.0 shows geography. Nothing on the map moves, and nothing pretends to: there are no live positions, timetables or simulated people yet.

## What you can do

- Explore 26 cantons, 2,110 communes, 3,486 rail, tram and metro sections and 1,803 railway stations, with major roads, lakes, rivers and land cover.
- Search in several languages and spellings. `Zuerich`, `Coire` and `ZH` all work.
- Click anything on the map for facts, with the source and reference date next to them.
- Switch layers, colour communes by population density, change to the dark map, and share the exact view as a link.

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
pnpm data:build    # downloads about 240 MB once, then builds in about 25 seconds
pnpm data:test     # runs the pipeline offline on a small extract
```

The build stops when a check fails, for example when a commune is missing or populations do not add up to the canton totals. The last good data stays in place. Results are in [`data/reports/build.json`](data/reports/build.json).

Two federal files are replaced by their publisher from time to time. The build then reports a checksum mismatch and names the command that accepts the new edition.

## How it is built

React, TypeScript, Vite and MapLibre GL JS in the browser. Python with GeoPandas, Shapely and tippecanoe at build time. The result is a folder of static files; there is no server, database, account or API key.

- [Architecture](docs/architecture/overview.md) and decisions
- [Data sources and licences](docs/data-sources.md)
- [Release notes, measurements and runbook](docs/releases/v0.1.0.md)
- [Roadmap](docs/roadmap.md)

![Zürich on the dark map with the main station selected](docs/images/zurich-dark.webp)

## Data

© swisstopo; Federal Office of Transport FOT; Federal Statistical Office FSO; data.sbb.ch; Wikidata. All sources allow reuse and redistribution, most on the condition that they are named. If you publish a copy, keep the attribution line on the map.

Swiss Atlas is an independent project and not affiliated with any of these organisations.

## Licence

The code is available under the [MIT licence](LICENSE). It does not cover the map data in `apps/web/public/data`, `data/fixtures` and `data/snapshots`: those files stay under the [terms of their publishers](docs/data-sources.md). The typeface Instrument Sans is licensed under the SIL Open Font License.
