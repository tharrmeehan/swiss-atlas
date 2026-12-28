# Roadmap

Order, not dates. Each step should be useful by itself.

## 0.2.0: Public transport playback

Trains move across the map according to the published timetable.

1. Rail graph: snap section ends to nodes, check connectivity, correct or exclude the wrong references listed in [ADR 3](architecture/adr-003-simulation-extension-points.md).
2. Timetable snapshot for one day as a pinned source. Candidate: the GTFS export on [opentransportdata.swiss](https://opentransportdata.swiss/). Terms, size and stop number coverage still have to be verified.
3. Match trips to graph paths and report the share that could not be matched.
4. Playback clock with speed control.
5. Animated layer, labelled as scheduled movement.

Start with one line, for example Zürich to Bern, before covering the country.

Smaller items that fit alongside:

- Move to the 2027 boundaries, and find former communes under their new name.
- Search for bus, tram and boat stops with an index that loads on demand.
- Peaks and passes in search.
- Interface in German, French and Italian.

## Later

- **Synthetic population:** artificial households that match published statistics, never real people.
- **Road mobility:** a routable road network and modelled traffic.
- **Multimodal simulation:** trips that combine walking, public transport and cars.
- **Scenarios and analytics:** compare what happens when a line or a timetable changes.
