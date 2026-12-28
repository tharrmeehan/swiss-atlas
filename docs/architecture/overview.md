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
  T --> D[(public/data)]
  subgraph run[Browser]
    D --> M[MapLibre map]
    D --> I[Search index and inspector]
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
| `fallback.geojson` | Simplified cantons and large lakes | Only when tiles fail |

The contracts are defined twice, in `pipelines/geo/src/atlas_geo/contracts.py` and `apps/web/src/domain/contracts.ts`. Tests on both sides read the published files, so the two cannot drift apart unnoticed.

Two differences from the contract sketched in the project brief:

- Entities carry a `datasetId` and `classification`. Publisher, date and licence are looked up in the catalog, not repeated 4,757 times.
- `kind` is `road` for a whole numbered route, not `road_segment`. A click on the A1 selects the A1. Rail sections and bus stops exist only in the tiles and have their own small schemas.

## Pipeline

One module per source under `adapters/` translates source fields into plain columns. The rest of the code never sees a source field name. Unknown source codes raise an error, so a schema change cannot silently empty a layer.

**Borders.** Commune polygons are simplified together as one coverage with a tolerance of 5 m. Cantons and the country are dissolved from the result, so all three levels share identical lines. Cantonal lake areas and shared communal land are part of the coverage; without them cantons would have holes. Borders are exported as lines, each once and at its highest level.

**Island map.** Land cover, rivers and roads are clipped to Switzerland. Lakes on the border stay whole.

**Failure.** A build writes to a staging folder and replaces the published files only at the end.

## Web app

| Folder | Responsibility |
|---|---|
| `domain/` | Contracts, loading, lookups. No map code. |
| `features/map/` | The only place that knows MapLibre |
| `features/*` | Search, layers, inspector, sources |
| `app/` | State, URL, composition |

**The style is a function of state.** `buildStyle(state)` returns the complete map style and MapLibre applies the difference. Toggling layers or changing the theme cannot add a layer twice or lose the selection. `MapController` is the only owner of the map instance.

**React stays out of the frame loop.** The camera reaches React after a movement ends. The compass needle is rotated directly.

**Search runs on the main thread.** The index has fewer than 5,000 entries, so a worker would add complexity without a visible gain.

**Legend and layer switches are one panel.** Both read their colours from `palette.ts`, the same file the map uses.

## Decisions

- [ADR 1: Static files only](adr-001-static-first.md)
- [ADR 2: PMTiles, pinned sources and committed artifacts](adr-002-formats-and-provenance.md)
- [ADR 3: Extension points for simulation](adr-003-simulation-extension-points.md)
