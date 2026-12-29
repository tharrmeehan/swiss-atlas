# Streets, paths and walks

Added to 0.3.0. Decisions: [ADR 10](adr-010-streets.md) and [ADR 11](adr-011-walks.md). Results and gates: [backlog](../backlog/v0.3.0-spatial-environment.md).

## Three things that must not be confused

| | What it is | Where | Checked for |
|---|---|---|---|
| **Mapped streets and paths** | Every line of swissTLM3D that is a street or path, 258,383 km | All of Switzerland, from zoom 11 | Nothing about access |
| **Walking network** | Lines an ordinary walk may use, joined at shared ends | Baden, Winterthur, Zürich and Zermatt with 1.5 km around them | Access, connection, height at junctions |
| **Walks** | Trips of the fictional population that fit on foot | Inside those four communes | Way, distance, pace, same times as the population |

A line on the map is no promise that somebody may walk there. The app says so when a street is selected.

```mermaid
flowchart LR
  T[swissTLM3D] --> S[Streets in words]
  S --> D[Join, clip, tile] --> P[(streets.pmtiles)]
  S --> G[Walking network per commune]
  B[Buildings, schools, settlement] --> J[Junctions as places]
  G --> J
  M[Trips of the population] --> W[Walks]
  J --> W
  G --> W
  W --> F[(walks-*.bin)]
  P --> Map
  F --> E[Walk evaluator]
  K[Playback clock] --> E
  Q[(population.bin)] --> E
  E --> Map
  E --> Inspector
```

## Pipeline

| Module | Does |
|---|---|
| `adapters/tlm3d.py` | Codes of the source in words, following its [object catalogue](https://www.swisstopo.admin.ch/dam/de/sd-web/A3kQ2dAgenqG/2026-02%20swissTLM3D%202.4%20OK-DE.pdf). An unknown code stops the build |
| `streets.py` | Clips to Switzerland and joins pieces that read the same. Checks that no length is lost |
| `walking/profile.py` | Which lines a walk may use, and what a metre costs |
| `walking/graph.py` | Network, connected parts, heights, ways |
| `walking/places.py` | Junctions that may stand for a home, workplace, school or errand |
| `walking/journeys.py` | Chain of places through a day, outcome of every local trip |
| `walking/config.py` | Regions, every chosen number, rules shown in the app |

**Coordinates.** All lengths, buffers and distances are in LV95. Degrees appear only in the exported files, with a resolution of about 10 cm for ways.

**Identifiers.** Every line of the walking network keeps its swissTLM3D UUID, and the published ways carry it. Row numbers are only valid within one build. `walks.json` names the edition of the network, the version of the walking rules and the build of the population. The app refuses files that do not belong together.

**Add a commune** by its official number in `REGIONS` and rebuild. The gates decide whether it is good enough. Davos was tried and failed: 7.8% of its built-up junctions are only reached through a road tunnel or over mountain trails, and 3% is the limit.

## Browser

`features/walking` follows the layout of the other features: `data` reads, `engine` calculates, `model.ts` connects, `ui` and `rendering` show.

- **Where somebody is** depends on the minute only. The engine takes departure and arrival from the population and the way from the walk file.
- **One clock.** `Playback.onFrame` hands the instant of each drawn frame to the walks. They have no timer.
- **Loading.** The manifest loads with the population, a commune when it comes into view at town level or when one of its residents is selected.
- **Drawing.** One WebGL layer for all walkers, the same code as for vehicles. Single people appear from zoom 12.5 on, never across the country.
- **Known place before and after a walk.** A selected resident waits at the end of a walk until the next trip. After a trip without a route the place is unknown, and no marker is shown.
