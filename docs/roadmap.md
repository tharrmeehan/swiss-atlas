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

## Next for line colours

- Colours of the S-Bahn Zürich and of regional networks, from feeds with Swiss Journey IDs and usable terms. An `Origin` with a reader is all they need.
- Numbers of the line directory for all lines, once its new version ties them to journeys.
- From the list of lines to a journey on the map.

## Next for the population

- A weekend day, once a published table supports it. Until then weekends stay empty.
- Commuters who live abroad. The FSO publishes them by commune of work.
- A newer commuter matrix. The current one is from December 2020.
- The model at the edge of the day: night shifts and nights away.
- A resident shown at the commune where the plan puts them, while the clock runs.

## Next for streets and walks

- Water and land cover from swissTLM3D at street level.
- More communes. Add the number to `REGIONS`; the gate decides.
- Slopes in pace and choice of way.
- A way for the many short trips the planned time does not fit. That needs a population model that knows distances inside a commune.

## Next for roads

0.5.0 simulates [every private car of the country](architecture/adr-015-every-car.md) on a [driving network](architecture/adr-013-road-network.md) from OpenStreetMap. Open:

- **What is missing on the roads:** lorries, vans, through traffic, and people who live abroad.
- **Queues that take room** and block the roads behind them.
- **A plan that knows the means of transport,** with times that fit the way. Today a car waits at the destination until the plan goes on, and who is late shortens the stay.
- Passengers, slopes, parking, and the way between car and door.

## 0.6.0: Journeys on scheduled services

- **Start from `roads/legs.py`.** `propose` returns a car leg for a trip, or the reasons why there is none. Walks and connections need the same form: trip number, times, distance, reasons.
- **Never count a trip twice.** `people.bin` and `walks-*.bin` already say which trips have a way.
- Connections with changes and walking to stops. `StopIndex` knows which services leave a stop, and when. The walking network can lead to them; it has no pavements, lifts or station interiors.
- After mode choice, store service edition, trip, service day, boarding and alighting stops in a separate assignment. Only a feasible connection can use `Evaluator.locate` for an on-board position. Keep missed connections and unassigned demand explicit.
- Passenger counts per station to compare with.

## Next: corrections of 0.6.0

- Correct the interchange stations of both Scenario Lab corridors, whose numbers belong to other stations than intended. Details are in the [handoff](../HANDOFF.md). Results of 0.6.0 and 0.7.0 change with it, so their notes need new numbers.

## Next for regional impact

0.7.0 compares [reach, travelers and emissions](architecture/regional-impact.md) for trains in two corridors. Open:

- Several departures instead of one minute.
- Walks at both ends, once walking networks cover the corridor. Until then access is from station to station.
- Buses and trams, in the search and in the plans of the residents.
- Destinations other than stations, with a source whose terms allow it.
- A closed road, which today has no regional analysis.

## Next for buildings

0.8.0 shows [federal building models](architecture/adr-018-buildings.md) as scenery. Open:

- Relief under everything, so that slopes between buildings show. Roads, rail, vehicles and walkers would all need heights first.
- Trees and bridges from the same service.
- Facts about a building. Version 3.0 carries the federal building number (EGID), 2.0 does not. That needs checked identifiers, coverage and terms before anything is joined.

## Later

- **Multimodal journeys:** walking, public transport and cars in one trip.
- **Scenarios and analytics:** compare what happens when a line or a timetable changes.
