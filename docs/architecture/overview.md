# Architecture

Swiss Atlas has two halves that meet in a folder of static files.

```mermaid
flowchart LR
  subgraph build[Build time, Python]
    S[Pinned sources] --> A[Source adapters]
    A --> N[Normalised layers, LV95]
    N --> C{Checks}
    C -->|pass| T[Tiles, index, catalog]
    C -->|fail| X[Stop, keep last release]
  end
  G[Timetable] --> P[Service days, patterns]
  A --> P
  P --> W[Paths on networks]
  W --> C
  T --> D[(public/data)]
  subgraph run[Browser]
    D --> M[MapLibre map]
    D --> I[Search index and inspector]
    D --> E[Playback engine]
    K[Clock] --> E
    E --> M
    E --> I
  end
```

## Published files

| File | Content | Loaded |
|---|---|---|
| `geography.pmtiles` | Country, cantons, communes, borders | Visible tiles only |
| `landscape.pmtiles` | Land cover, lakes, rivers, place names | Visible tiles only |
| `mobility.pmtiles` | Rail, stations, stops, roads | Visible tiles only |
| `index.json` | 4,757 searchable places with their facts | At start |
| `catalog.json` | Sources, licences, methods, checksums | At start |
| `transit.json` | Validity, coverage per day and mode, methods | At start |
| `transit-*.bin` | Timetable and paths of one mode, all 364 days | At start, rail first and buses last |
| `fallback.geojson` | Simplified cantons and large lakes | Only when tiles fail |

The contracts are defined twice, in `pipelines/geo/src/atlas_geo/contracts.py` and `apps/web/src/domain/contracts.ts`. Tests on both sides read the published files, so the two cannot drift apart unnoticed.

Two differences from the contract sketched in the project brief:

- Entities carry a `datasetId` and `classification`. Publisher, date and licence are looked up in the catalog, not repeated 4,757 times.
- `kind` is `road` for a whole numbered route, not `road_segment`. A click on the A1 selects the A1. Rail sections and bus stops exist only in the tiles and have their own small schemas.

## Pipeline

One module per source under `adapters/` translates source fields into plain columns. The rest of the code never sees a source field name. Unknown source codes raise an error, so a schema change cannot silently empty a layer.

**Borders.** Commune polygons are simplified together as one coverage with a tolerance of 5 m. Cantons and the country are dissolved from the result, so all three levels share identical lines. Cantonal lake areas and shared communal land are part of the coverage; without them cantons would have holes. Borders are exported as lines, each once and at its highest level.

**Island map.** Land cover, rivers and roads are clipped to Switzerland. Lakes on the border stay whole.

**Timetable.** `transit/gtfs.py` reads and checks the feed, `calendar.py` decides which service runs when, `networks.py` and `matching.py` find the way between stops, `export.py` writes the files. See [ADR 4](adr-004-time.md) and [ADR 5](adr-005-paths.md).

**Failure.** A build writes to a staging folder and replaces the published files only at the end.

## Web app

| Folder | Responsibility |
|---|---|
| `domain/` | Contracts, loading, lookups. No map code. |
| `features/map/` | The only place that knows MapLibre |
| `features/mobility/data` | Reads the timetable files |
| `features/mobility/engine` | Clock, service time, positions, departures. No React, no MapLibre |
| `features/mobility/rendering` | Vehicle layer and route of the selected journey |
| `features/mobility/ui` | Playback bar, journey, station board, coverage |
| `features/mobility/playback.ts` | Frame loop. Connects the four above |
| `features/*` | Search, layers, inspector, sources |
| `app/` | State, URL, composition |

**The style is a function of state.** `buildStyle(state)` returns the complete map style and MapLibre applies the difference. Toggling layers or changing the theme cannot add a layer twice or lose the selection. `MapController` is the only owner of the map instance.

**React stays out of the frame loop.** The camera reaches React after a movement ends. The compass needle is rotated directly. Playback publishes a small view five times a second, and components subscribe to the part they need.

**One clock.** Every position, count and departure is computed from the instant of `PlaybackClock`. Nothing else keeps simulated time.

**Search runs on the main thread.** The index has fewer than 5,000 entries, so a worker would add complexity without a visible gain.

**Legend and layer switches are one panel.** Both read their colours from `palette.ts`, the same file the map uses.

## Decisions

- [ADR 1: Static files only](adr-001-static-first.md)
- [ADR 2: PMTiles, pinned sources and committed artifacts](adr-002-formats-and-provenance.md)
- [ADR 3: Extension points for simulation](adr-003-simulation-extension-points.md)
- [ADR 4: Service days, minutes and the playback clock](adr-004-time.md)
- [ADR 5: Where vehicles go](adr-005-paths.md)
- [ADR 6: Timetable files and vehicle rendering](adr-006-playback-data-and-rendering.md)
