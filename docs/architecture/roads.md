# Roads and simulated cars

Decisions: [ADR 13](adr-013-road-network.md) for the network, [ADR 14](adr-014-drives.md) for tours and places, [ADR 15](adr-015-every-car.md) for everything about drivers and jams.

## Four things that must not be confused

| | What it is | Where |
|---|---|---|
| **Mapped streets** | Every line of swissTLM3D, for looking at | All of Switzerland |
| **Driving network** | Roads of OpenStreetMap that a car may use, with directions, turn bans, barriers, lanes and signals | Switzerland and a strip around it |
| **Drives** | Trips of the fictional population that a simulated car makes on that network. One car is one car | All residents |
| **Use of a road** | How many simulated cars enter it in an hour, by direction | The same |

None of it is traffic. The counts of the Federal Roads Office are shown next to the result and never go into it.

```mermaid
flowchart LR
  O[OpenStreetMap extract] --> G[Driving network]
  P[Everybody's day] --> T[Tours]
  B[Buildings of swissTLM3D] --> A[Points on streets]
  G --> A
  A --> T
  V[Mobility survey, registered cars] --> D[Who drives]
  T --> D
  D --> R[Quickest routes]
  G --> R
  R --> S[Simulated day]
  S -->|jams of the day before| R
  S -->|time lost per commune| D
  S --> F[(full/)]
  S --> C[Comparison with counts]
```

## Pipeline

| Module | Does |
|---|---|
| `adapters/osm.py` | Reads ways, barriers, signals and restrictions as mapped. Decides nothing |
| `roads/profile.py` | What a car may use, in which direction, how fast, and what a turn costs |
| `roads/graph.py` | Cuts ways into segments, applies turn bans, finds the part in which every place can be reached and left |
| `roads/anchors.py` | Points on public streets where cars start and arrive |
| `roads/survey.py` | Published figures about drivers and cars, brought to the groups of the model |
| `roads/drivers.py` | Which tours are driven, by whom and with which car |
| `roads/search.py` | Quickest route between two points at a time of day, knowing the usual jams |
| `roads/traffic.py` | The day with all cars: capacity, queues, and times that follow from the average waits |
| `roads/counts.py` | Comparison with the automatic counts |
| `roads/export.py` | Files and map layer |
| `roads/legs.py` | Proposes a single drive for later releases. See below |
| `roads/config.py` | The region and every chosen number, with its explanation |

**Another region** is another `Region` in `config.py`: the whole country, whole cantons or single communes, and the distance to read beyond them.

**The cache** lies in `data/work/full`. The finished cars are named by the sources, the numbers in `config.py`, the population and the code in `roads/`. Any change makes them again, which keeps a computer busy for a long time. Delete the folder to start over.

### Names of road pieces

`22967258/0-2` is OpenStreetMap way 22967258 from its first to its third point, in that direction. `22967258/2-0` is the other direction. Parallel roads are other ways, so a name never stands for two pieces. A name is valid for one extract and one version of the rules. The number of a segment in the files is only valid for one build.

## Files

All of them lie in `public/data/full`, are made by `pnpm data:build` and are not in Git.

| File | Content | Loaded |
|---|---|---|
| `full.json` | Region, chosen numbers, fit to the survey, comparison with the counts, jams, control values | With the view |
| `network.bin` | Segments, shapes of the used ones, and which road usually follows which | With the view |
| `delays.bin` | How long the average car waits at the end of a road, every five minutes | With the view |
| `cars-HH.bin` | Every drive that is under way in the hour, with its route | When the clock gets near |
| `use-HH.bin` | Cars that enter each direction of a road in the hour | With the colours of the roads |
| `people.bin` | Everybody's household, age class, role and trips, one part per commune | Only the part of a selected person |
| `roads.pmtiles` | The same segments as a map layer. The number of a line is its row in `network.bin` | Visible tiles only |

**Routes are short.** Nearly always a car goes on where most cars go on, so only the junctions where it does not are written down.

**Times are not stored.** They follow from the start, the free time on every segment and the average waits. The app adds them up in the same whole numbers as the pipeline, and tests compare both at nine moments of the day.

A drive over the edge of an hour is in both files. The app counts it once.

## Browser

`features/roads` has the layout of the other features.

- **One clock.** The playback clock asks the worker for the next moment before the present one is over. There is no timer and no routing.
- **Where a car is** depends on the moment and the run only: with jams, or the same starts and routes on free roads.
- **Use of a road** is a number per hour. An hour that is not loaded is unknown, not empty.
- **Drawing.** Cars are points in a layer of their own. Roads are tiles with a class per direction as feature state.
- **Without the folder `full`** the view says that this copy has no cars. Everything else works.

## A proposal for one drive

```python
from atlas_geo.roads.legs import Request, propose

leg = propose(network, Request(demand=359324, origin=(12, 400), destination=(977, 250),
                               departure_ms=65_400_000, latest_arrival_ms=67_200_000),
              at_edge, inside)
```

The result is a `CarLeg` with arrival, distance, directed edges and flags such as `limit_not_mapped`, or the reasons why there is none. It assigns no car and changes no trip. `demand` is the number of the trip in the population, so that walking, public transport and car legs can later be compared for the same trip without counting anybody twice.
