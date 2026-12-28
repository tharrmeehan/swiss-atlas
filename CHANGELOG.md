# Changelog

## 0.2.0: Public transport playback

### Added

- Trains, trams, metro, buses, boats, cableways and funiculars move by the official timetable, for every day from 13 December 2026 to 11 December 2027.
- Playback with date, time slider, single steps and speeds from 1× to 300×. The curve above the slider shows how many trips run through the day.
- Click a vehicle to see its line, operator, stops, planned times and route. The map can follow it.
- Planned departures and arrivals at every station and stop, from the simulated time on. Each entry opens its journey.
- Layer switches per mode, with the number of trips running at the moment.
- Links that restore the moment and the selected journey.
- A coverage table per day: scheduled, drawn, partly drawn, not drawn, on request.

### Changed

- The app opens with the playback running. It waits for you if your system asks for less motion.
- Railway and tram lines are paler while vehicles are shown on them.
- A first visit loads about 7.4 MB instead of 2 MB.
- Rebuilding the data downloads 3.3 GB once instead of 240 MB.

### Known limits

- Positions are calculated from planned times. There are no live positions, delays or cancellations.
- Vehicles take the shortest way along the network between two stops. An express may really use a parallel line.
- Times are whole minutes, so vehicles can look too fast or too slow on short sections.
- Most vehicles disappear at the border, because the networks end there.
- Cableways that only publish an interval are left out.

## 0.1.0: Geospatial foundation

### Added

- National map with cantons, communes, railways, trams, stations, major roads, lakes, rivers, land cover and place names, in a light and a dark style.
- Search across cantons, communes, railway stations, lakes and numbered roads, with other languages, umlaut spellings and tolerance for typing errors.
- Details for every selected place, with source, reference date and a clear note where a value is not published.
- Layer panel that doubles as the legend, population density by commune, and optional terrain relief from swisstopo.
- Links that restore the view, the layers and the selected place.
- Simplified canton map when detailed tiles cannot be loaded, and working search when the browser has no WebGL.
- Reproducible data build from eight pinned sources and 16 automatic checks.

### Known limits

- Roads, lakes and land cover come from a 1:200,000 model and can sit tens of metres away from rail and borders at high zoom.
- Bus, tram, boat and cableway stops can be clicked but not searched.
- A link does not remember a selected rail section or bus stop.
- The rail network is not a tested routing graph.
- Data shows the state of 2026. Several communes merge on 1 January 2027.

### Not included

- Timetables, vehicle positions, routing, simulated residents and any animation. See the [roadmap](docs/roadmap.md).
