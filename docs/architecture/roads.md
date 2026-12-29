# Roads and simulated cars

Added in 0.4.0. Decisions: [ADR 13](adr-013-road-network.md) and [ADR 14](adr-014-drives.md). Results: [release notes](../releases/v0.4.0.md).

## Four things that must not be confused

| | What it is | Where |
|---|---|---|
| **Mapped streets** | Every line of swissTLM3D, for looking at | All of Switzerland |
| **Driving network** | Roads of OpenStreetMap that a car may use, with directions, turn bans, barriers and signals | Canton Aargau and 15 km around it |
| **Drives** | Trips of the fictional population that a simulated car makes on that network | Residents of Aargau whose tour stays in the canton |
| **Use of a road** | How many simulated cars came along. One car per record, not per person | The same |

None of it is traffic. No count, no detector and no real car is behind any number.

```mermaid
flowchart LR
  O[OpenStreetMap extract] --> G[Driving network]
  P[Trips of the population] --> T[Tours that fit]
  B[Buildings of swissTLM3D] --> A[Points on streets]
  G --> A
  A --> R[Quickest routes]
  G --> R
  T --> R
  R --> C[Cars and accepted drives]
  C --> F[(roads-*.bin by hour)]
  C --> Q[Run with a limit] --> S[(roads.bin)]
  G --> S
  G --> M[(roads.pmtiles)]
  F --> E[Drive evaluator]
  S --> E
  K[Playback clock] --> E
  E --> V[Cars, use of roads, inspectors]
```

## Pipeline

| Module | Does |
|---|---|
| `adapters/osm.py` | Reads ways, barriers, signals and restrictions as mapped. Decides nothing |
| `roads/profile.py` | What a car may use, in which direction, how fast, and what a turn costs |
| `roads/graph.py` | Cuts ways into segments, applies turn bans, finds the part in which every place can be reached and left |
| `roads/search.py` | Quickest route between two points, and the cache of routes |
| `roads/anchors.py` | Points on public streets where cars start and arrive |
| `roads/tours.py` | Who drives, with which car, and the outcome of every trip |
| `roads/queue.py` | Waiting at a place with a made-up limit |
| `roads/export.py` | Files and map layer |
| `roads/legs.py` | Proposes a single drive for later releases. See below |
| `roads/config.py` | The region and every chosen number, with its explanation |

**Another region** is another `Region` in `config.py`: whole cantons, single communes, or both, and the distance to read beyond them. Everything else follows. The gates decide whether it is good enough.

**The cache** lies in `data/work/full`. The cut of the extract is named by the checksum of the source and its box. Routes are named by the network with all times and turn costs, the version of the rules and the cost policy. Any change makes a new file. Delete the folder to start over.

### Names of road pieces

`22967258/0-2` is OpenStreetMap way 22967258 from its first to its third point, in that direction. `22967258/2-0` is the other direction. Parallel roads are other ways, so a name never stands for two pieces. A name is valid for one extract and one version of the rules. The number of a segment in the files is only valid for one build.

## Files

| File | Content | Loaded |
|---|---|---|
| `roads.json` | Region, outcomes, network figures, chosen numbers, comparison, control values | With the view, or with a resident of Aargau |
| `roads.bin` | Segments, shapes of the used ones, outcome of every trip, cars, journeys, waiting in the second run | With the view |
| `roads-HH.bin` | Routes of all journeys that touch the two hours from HH on | When the clock gets near |
| `roads.pmtiles` | The same segments as a map layer. The number of a line is its row in `roads.bin` | Visible tiles only |

Who drives and when stays in `population.bin`. A drive has a trip number and a duration in whole milliseconds. Times on every segment follow from the duration of the segment and what is lost at its end. The app adds them up in the same whole numbers as the pipeline and refuses a file that ends a journey in another millisecond.

A journey over the edge of two files is in both. The app takes it from whichever comes first.

## Browser

`features/roads` has the layout of the other features.

- **One clock.** `Playback.onFrame` hands the instant to the cars. There is no timer and no routing.
- **Where a car is** depends on the moment and the run only. A binary search finds its segment.
- **Use of a road** is counted from the routes of the last 15 minutes, never stored. An hour that is not loaded makes roads dashed, not empty.
- **Drawing.** Cars use the WebGL layer of the vehicles. Roads are tiles with a class per direction as feature state, at most one update per simulated minute while time runs.
- **Following** ends with Escape, by dragging the map, or by choosing something else.

## A proposal for one drive

```python
from atlas_geo.roads.legs import Request, propose

leg = propose(network, Request(demand=359324, origin=(12, 400), destination=(977, 250),
                               departure_ms=65_400_000, latest_arrival_ms=67_200_000),
              at_edge, inside)
```

The result is a `CarLeg` with arrival, distance, directed edges and flags such as `limit_not_mapped`, or the reasons why there is none. It assigns no car and changes no trip. `demand` is the number of the trip in the population, so that walking, public transport and car legs can later be compared for the same trip without counting anybody twice.
