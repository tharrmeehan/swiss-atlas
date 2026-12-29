# ADR 9: Population in the browser

**Status:** accepted for 0.3.0

## Records instead of finished counts

`population.bin` holds every fictional household, resident and trip. The browser counts them for the moment on the clock.

| | Size | Any minute | Single residents | Trips by purpose |
|---|---|---|---|---|
| Counts per commune and hour | smaller | no | no | no |
| **Records** | **2.00 MB** | **yes** | **yes** | **yes** |

Counts, map and the day of a resident come from the same rows. The file uses the column layout of the timetable ([ADR 6](adr-006-playback-data-and-rendering.md)) and is loaded only when the population view is opened. Inspecting a household needs no further download.

`population.json` carries assumptions, fit and control sums. A test compares the control sums of the pipeline with the evaluator in the browser, down to the thousandth. If the two files are from different builds, the app refuses them.

## Counting

`PresenceEvaluator` sorts all departures and arrivals once and keeps the full counts for every half hour. Any minute is the nearest earlier count plus the changes since. The result depends on the minute only, never on what was shown before. An independent evaluator in the tests walks through every trip and has to agree.

The model has minutes, the clock has milliseconds. Nothing is counted or drawn again within a minute.

## No second clock

`features/population/model.ts` subscribes to `Playback`. The population view has the same date, slider and speed as the map. Vehicles keep running; they are hidden at first so that two kinds of movement do not mix, and one switch shows them.

## Drawing

**Communes** are coloured through MapLibre's feature state: one class per commune, sent only when it changes. The colours are part of the style, which stays a function of state. `MapController.colourCommunes` is the only place that sets it.

**Trips** are a GeoJSON source with arcs between communes, drawn for one hour at a time. The arcs fade from start to destination, and a ring stands for trips within a commune. They are not routes, and the legend says so. The country shows the 150 largest pairs, a selected place its 60 largest. The counts beside the map include all of them.

**Unnamed communes** have no place on the map. Their trips are counted and listed, but not drawn.

## Two meanings of a number

The interface keeps apart what is published, what is modelled and how many records stand behind it. Weighted numbers from 1,000 on are rounded to ten people.

## Alternatives

- **deck.gl for arcs:** a second rendering library for at most 162 lines.
- **Moving dots for all residents:** looks like tracking, and suggests routes that do not exist. Only trips with a checked way get one, in four communes, see [ADR 11](adr-011-walks.md).
- **Web worker:** another copy or transfer of the index. Reconsider if [seek times](../releases/v0.3.0.md) cause trouble on smaller devices.
