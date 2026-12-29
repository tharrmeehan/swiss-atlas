# ADR 3: Extension points for simulation

**Status:** direction written for 0.1.0. Release 0.2.0 implements network, schedules, clock and rendering, see [ADR 4](adr-004-time.md), [ADR 5](adr-005-paths.md) and [ADR 6](adr-006-playback-data-and-rendering.md). Release 0.3.0 adds `synthetic` residents, see [ADR 7](adr-007-synthetic-population.md) to [ADR 9](adr-009-population-in-the-app.md), and a checked walking network for four communes, see [ADR 11](adr-011-walks.md). Release 0.4.0 adds a driving network and simulated cars for one canton, see [ADR 13](adr-013-road-network.md).

## What exists

- Stable ids: `station:8503000` uses the national stop number that Swiss timetables use too. `rail:…` uses the id of the federal network.
- A map style built from state, to which a separate animated layer can be added.
- `classification` on every entity, which already allows `synthetic`.

## What is missing for a routable network

The federal rail data names a start and an end node for every section. That is a promising basis, but it is **not a validated graph**. In the edition of 25 October 2026:

- half of the sections end within 0.5 m of their node, and 99 % within 60 m,
- 15 line ends are more than 100 m away,
- 2 line ends reference a node far away from the line. One points to the other side of the country. The build removes those names.
- Connectivity, permitted directions and turnouts have not been checked.

## Intended seams

| Concern | Direction |
|---|---|
| Network topology | A separate artifact with nodes, edges, travel mode and a reference to the drawn geometry. Snapping rules and connectivity checks belong to the pipeline. |
| Schedules | Timetable snapshots as another pinned source, joined by stop number. |
| Clock | One deterministic playback time with a speed, owned by the app and independent of the wall clock. |
| Moving actors | Snapshots with id, type, time, position, route reference, and whether the position is scheduled, estimated or measured. |
| Rendering | An own animated layer above the static map. deck.gl is a candidate and should be adopted only after measuring MapLibre's own layers. |

Motion that is interpolated from a timetable must be labelled as scheduled, never as a live position.
