# Changelog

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
