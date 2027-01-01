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
  H[Official statistics] --> Y[Fictional households, days]
  A --> Y
  Y --> C
  T --> D[(public/data)]
  subgraph run[Browser]
    D --> M[MapLibre map]
    D --> I[Search index and inspector]
    D --> E[Playback engine]
    D --> Q[Population evaluator]
    K[Clock] --> E
    E --> M
    E --> I
    K --> Q
    Q --> M
    Q --> I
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
| `colors.json` | Published colours of the lines, their source, and the gaps | At start, used once the map is complete |
| `transit-*.bin` | Timetable and paths of one mode, all 364 days | At start, rail first and buses last |
| `population.json` | Assumptions, fit and control sums of the population | When the population view is opened |
| `population.bin` | Fictional households, residents and trips | When the population view is opened |
| `emissions.json` | Emission factors with the published figures behind them | When the regional impact of a scenario is opened |
| `streets.pmtiles` | All mapped streets and paths | Visible tiles only, from zoom 11 |
| `walks.json` | Communes with walks, outcomes, rules and network figures | With the population view |
| `walks-*.bin` | Ways of the walks in one commune | When the commune is in view or one of its residents is selected |
| `full/` | Every simulated car and everybody's day, see [Roads and simulated cars](roads.md#files). Not in Git | When the roads are opened |
| `fallback.geojson` | Simplified cantons and large lakes | Only when tiles fail |

3D buildings and the terrain relief are not in this list. The browser loads them from swisstopo, and only when somebody switches them on. See [ADR 18](adr-018-buildings.md).

The contracts are defined twice, in `pipelines/geo/src/atlas_geo/contracts.py` and `apps/web/src/domain/contracts.ts`. Tests on both sides read the published files, so the two cannot drift apart unnoticed.

Two differences from the contract sketched in the project brief:

- Entities carry a `datasetId` and `classification`. Publisher, date and licence are looked up in the catalog, not repeated 4,757 times.
- `kind` is `road` for a whole numbered route, not `road_segment`. A click on the A1 selects the A1. Rail sections and bus stops exist only in the tiles and have their own small schemas.

## Pipeline

One module per source under `adapters/` translates source fields into plain columns. The rest of the code never sees a source field name. Unknown source codes raise an error, so a schema change cannot silently empty a layer.

**Borders.** Commune polygons are simplified together as one coverage with a tolerance of 5 m. Cantons and the country are dissolved from the result, so all three levels share identical lines. Cantonal lake areas and shared communal land are part of the coverage; without them cantons would have holes. Borders are exported as lines, each once and at its highest level.

**Island map.** Land cover, rivers and roads are clipped to Switzerland. Lakes on the border stay whole.

**Timetable.** `transit/gtfs.py` reads and checks the feed, `calendar.py` decides which service runs when, `networks.py` and `matching.py` find the way between stops, `export.py` writes the files. See [ADR 4](adr-004-time.md) and [ADR 5](adr-005-paths.md).

**Line colours.** `adapters/colors.py` reads three sources, `transit/colors.py` decides which line a colour belongs to and counts what is missing. See [ADR 12](adr-012-line-colours.md).

**Population.** `population/targets.py` brings the statistics to today's communes, `households.py` draws households and ages, `roles.py` and `destinations.py` decide who goes where, `activities.py` writes the day, `evaluate.py` compares the result with the statistics. Every chosen number is in `config.py`. See [ADR 7](adr-007-synthetic-population.md) and [ADR 8](adr-008-activity-day.md).

**Streets and walks.** `streets.py` prepares the street layer. `walking/` checks a network for a few communes and finds ways for trips that fit on foot. See [Streets, paths and walks](spatial-environment.md).

**Roads and drives.** `roads/` builds a driving network from OpenStreetMap, decides which tours of the population are driven, and simulates a day with all of these cars. See [Roads and simulated cars](roads.md).

**Failure.** A build writes to a staging folder and replaces the published files only at the end.

## Web app

| Folder | Responsibility |
|---|---|
| `domain/` | Contracts, loading, lookups. No map code. |
| `features/map/` | The only place that knows MapLibre |
| `features/mobility/data` | Reads the timetable files |
| `features/mobility/engine` | Clock, service time, positions, departures. No React, no MapLibre |
| `features/mobility/encoding.ts` | What the colour of a service means. The only place that knows |
| `features/mobility/rendering` | Vehicle layer, signs of lines and route of the selected journey |
| `features/mobility/ui` | Playback bar, journey, station board, coverage |
| `features/mobility/playback.ts` | Frame loop. Connects the four above |
| `features/population/data` | Reads the population files |
| `features/population/engine` | Modelled day, presence, trips, single residents. No React, no MapLibre |
| `features/population/model.ts` | Loads the files on demand and follows `Playback` |
| `features/population/ui`, `rendering` | Panel, inspectors, model dialog, arcs |
| `features/walking` | Ways of residents on foot: files, positions, panel and inspector section |
| `features/roads` | Simulated cars: files, positions, use of roads, panel and inspectors |
| `features/buildings/engine` | Loads and prepares buildings in a worker: manifests, meshes, ground. No React, no MapLibre |
| `features/buildings/model.ts` | Turns the switch into work and says what became of it |
| `features/buildings/rendering`, `ui` | Picture of the buildings inside the map, notice and settings |
| `features/*` | Search, layers, inspector, sources |
| `app/` | State, URL, composition |

**The style is a function of state.** `buildStyle(state)` returns the complete map style and MapLibre applies the difference. Toggling layers or changing the theme cannot add a layer twice or lose the selection. `MapController` is the only owner of the map instance.

**React stays out of the frame loop.** The camera reaches React after a movement ends. The compass needle is rotated directly. Playback publishes a small view five times a second, and components subscribe to the part they need.

**One clock.** Every position, count, departure and resident is computed from the instant of `PlaybackClock`. Nothing else keeps simulated time.

**Search runs on the main thread.** The index has fewer than 5,000 entries, so a worker would add complexity without a visible gain.

**Legend and layer switches are one panel.** Both read their colours from `palette.ts`, the same file the map uses.

## Decisions

- [ADR 1: Static files only](adr-001-static-first.md)
- [ADR 2: PMTiles, pinned sources and committed artifacts](adr-002-formats-and-provenance.md)
- [ADR 3: Extension points for simulation](adr-003-simulation-extension-points.md)
- [ADR 4: Service days, minutes and the playback clock](adr-004-time.md)
- [ADR 5: Where vehicles go](adr-005-paths.md)
- [ADR 6: Timetable files and vehicle rendering](adr-006-playback-data-and-rendering.md)
- [ADR 7: How the population is made](adr-007-synthetic-population.md)
- [ADR 8: One modelled weekday](adr-008-activity-day.md)
- [ADR 9: Population in the browser](adr-009-population-in-the-app.md)
- [ADR 10: Streets and paths for the whole country](adr-010-streets.md)
- [ADR 11: Walks are trips of the population](adr-011-walks.md)
- [ADR 12: Published colours of lines](adr-012-line-colours.md)
- [ADR 13: A driving network from OpenStreetMap](adr-013-road-network.md)
- [ADR 14: Drives are trips of the population](adr-014-drives.md)
- [ADR 15: Every car of the country](adr-015-every-car.md)
- [ADR 16: Scenario Lab](adr-016-scenario-lab.md)
- [ADR 17: Regional impact](adr-017-regional-impact.md)
- [ADR 18: Buildings in 3D](adr-018-buildings.md)
