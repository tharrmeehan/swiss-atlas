# Roadmap

Order, not dates. Each step should be useful by itself.

## Next for the timetable

- A scheduled job that fetches each new edition, rebuilds and runs the checks. The publisher asks for regular updates.
- Move to the 2027 boundaries, and find former communes under their new name.
- Search for bus, tram and boat stops, with an index that loads on demand.
- Starting scenes, such as Zürich in the morning or boats in summer.
- Paths for expresses where two lines run in parallel, once a source names the line.
- Interface in German, French and Italian.

**GTFS Realtime** was not built and not studied in depth. It needs a registered key and its terms limit the number of requests, so it would end the "static files only" design. It deserves its own decision.

## 0.3.0: Synthetic population

Artificial households that match published statistics, never real people.

Bounded first step: one canton, daily activities at commune level, trips assigned to scheduled services. It can reuse what exists:

| Exists in 0.2.0 | Use |
|---|---|
| `PlaybackClock`, `ServiceCalendar` | The same simulated time for people and vehicles |
| `StopIndex` | Which services leave a stop, and when |
| Legs and `Evaluator.locate` | A person on board is where the vehicle is |
| Commune numbers and populations | Totals the population has to match |
| `classification: synthetic` | Marks everything invented, in data and interface |

Still missing: a way to find connections with changes, walking to stops, and published statistics on households and work trips with terms that allow this use. Synthetic people must stay visibly different from scheduled services.

## Later

- **Road mobility:** a routable road network with directions, and modelled traffic.
- **Multimodal journeys:** walking, public transport and cars in one trip.
- **Scenarios and analytics:** compare what happens when a line or a timetable changes.
