# Changelog

## 0.4.0: Roads

### Added

- A view of simulated cars in the canton of Aargau: 9,085 drives of fictional residents on a weekday, there and back, on the clock of the timetable.
- "Follow a driver": the car on its route, with driver, planned and driven times, distance and the return trip. The resident shows the same drive.
- Roads coloured by the number of simulated cars in the last 15 minutes, for each direction. Click a road for its name, limit, counts and the cars on it.
- A second run in which cars queue at the Baregg tunnel, on the same routes and departures, with a comparison of both.
- "How the cars are made": rules, chosen numbers and what is missing.
- Links that restore the view, the run, a car or a road.
- Roads of OpenStreetMap as a source, with directions, turn bans, barriers, signals and speed limits.

### Changed

- "Map" and "Population" now stand beside "Roads" at the top of the panel.

### Known limits

- Not traffic: half of the possible tours of one canton, one car per record, no goods and no through traffic. Nothing was compared with traffic counts.
- Speeds and times at junctions are chosen values. The limit at the tunnel is made up.
- Roads for destination traffic only, or open at certain times, are not used.
- Only the model weekday. On weekends and holidays nobody drives, and the app says so.

## 0.3.0: Synthetic population

### Added

- A view of a fictional population: 191,334 residents in 83,929 households that stand for the 8.9 million people in private households, in all 2,110 communes.
- Where they are at any minute of a weekday: at home, at work, in education, on errands, at leisure or on the way. It follows the date, slider and speed of the timetable.
- Map colours for residents, people present, change against residents, and people at home, at work, in education or out on errands and leisure.
- Trips between communes by hour and purpose, for the country or one place.
- Published, modelled and present people for every canton and commune.
- Fictional residents with household and plan of the day. Every step of the plan moves the clock.
- "How the population is made": sources, assumptions, fit with the statistics, and what is missing.
- Links that restore the view, its settings and a fictional resident.
- 14 statistical sources, listed under "Data and sources".
- All mapped streets and footpaths of Switzerland, 258,383 km, from zoom 11 on. Large roads come first, paths last. Click one for its name, width class and surface.
- Fictional walkers in Baden, Winterthur, Zürich and Zermatt. Dots follow real streets at the times of their weekday plan.
- "Random walker": picks somebody on the way, shows the way, distance, planned times and pace, and can follow along.
- "Footpaths and tracks" as a layer of its own.
- The map zooms in to single streets.
- Lines in their published colours: vehicles, selected routes, station boards and journeys. Signs name the line on the map as you zoom in.
- "Colour by": published line colour, means of transport, service category, operator, or moving and standing. The choice is part of the link.
- The exact colour values of a line with their source, and a searchable list of all 3,293 lines, also of those without a colour.
- Three sources for colours: the national timetable in HRDF, the timetable of the ZVV, and a community list.

### Changed

- Vehicles show the colour of their line instead of the colour of their mode. "Colour by: Means of transport" brings the old colours back.
- In the population view, the colours of the communes fade at town level and the streets appear.
- The time slider shows the day's activity mix in Population and scheduled services in Map.

### Known limits

- 64% of the scheduled trips have no published colour, among them the S-Bahn Zürich and most regional buses. They are marked, not guessed.
- Most colours of trains come from volunteers, not from the railways.
- One weekday in school term. Weekends and public holidays have no model, and the app says so.
- Commuters from abroad, tourists and residents of institutions are missing.
- Places of work come from December 2020.
- Except for walks in four communes, trips have no route and no means of transport. They are not connected to the scheduled vehicles.
- Only 11% of the trips inside these communes have a walk. This is not the share of people who walk.
- A street on the map may be private or closed. Pavements, crossings and short ways between houses are not in the source.
- At street level, rivers and land cover can sit beside the streets, because they come from a coarser map.
- In small communes a few records stand for everybody.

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
