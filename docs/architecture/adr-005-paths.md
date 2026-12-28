# ADR 5: Where vehicles go

**Status:** accepted for 0.2.0

## Problem

The Swiss timetable has no `shapes.txt`. Its publisher tried to derive one and [found the quality unsatisfactory](https://opentransportdata.swiss/en/cookbook/timetable-cookbook/gtfs/). A straight line between two stops would send buses through lakes.

## Decision

Derive the way between two neighbouring stops from official networks, check it, and leave out what fails.

| Mode | Network | Why |
|---|---|---|
| Rail | Federal railway network, one graph per gauge; single tracks of swissTLM3D where it has a gap | Same lines the map draws, nodes carry the timetable's stop numbers |
| Tram, metro | The same | The same |
| Bus | swissTLM3D roads from 3 m width | 99.9 % of bus stops lie within 30 m of such a road |
| Boat | Boat lines of swissTLMRegio | swissTLM3D has only 27 lines |
| Cableway, funicular | swissTLM3D | Complete and exact |

A path belongs to a pair of stops, called a **leg**. Patterns share legs, so 39,000 patterns need only 90,000 lines.

## Method

1. **Stops.** Railway stops use the node with the same official number, if it lies within 500 m. All other stops use up to six nearby places on the network.
2. **Ways.** Dijkstra between all places of two neighbouring stops. Roads cost time, so main roads win over farm tracks. Everything else costs metres.
3. **Choice.** The places are chosen for the whole journey at once (Viterbi). Taking the nearest road for each stop alone would jump between parallel streets. Loops and repeated stops need no special case, because only the order counts.
4. **Checks.** A leg is refused if it is several times longer than the straight line, or if the vehicle would have to exceed a top speed (rail 210 km/h, bus 100, tram 80, boat 60, cableway 50).
5. **Gaps.** The federal railway network lacks a few connections. A way that is more than 1.3 times as long as the one along single tracks, plus 500 m, only exists because of such a gap and is refused. In this edition that finds three places: Sugiez to Ins, Rosshäusern to Gümmenen, and Dietfurt to Lichtensteig.
6. **Networks.** Per pattern, the network that explains most legs wins. A train cannot change gauge on the way.

## Quality levels

| Level of the brief | In this release |
|---|---|
| 1 Feed path | None, the feed has no shapes |
| 2 Derived network path | Every vehicle on the map |
| 3 Approximate path | Not built. No straight lines, not even as an option |
| 4 Timetable only | Legs without a path. The vehicle is hidden there, counted as "not drawn", and its times stay in the station boards |

## Result

Pairs of neighbouring stops with both ends in Switzerland:

| Mode | With a path | Of | Share |
|---|---|---|---|
| Rail | 13,520 | 13,566 | 99.7 % |
| Tram, metro | 2,235 | 2,243 | 99.6 % |
| Bus | 71,051 | 71,255 | 99.7 % |
| Boat | 620 | 620 | 100 % |
| Cableway, funicular | 354 | 362 | 97.8 % |

The missing rail pairs are Italian stations with Swiss numbers. The build fails if a share drops below 98 % (boats and cableways 95 %).

Path lengths match known line lengths, for example Zürich to Bern 117 km, Genève to Lausanne 60 km and Spiez to Visp 53 km. Four of them are tests.

## Limits

- **The shortest way is an assumption.** Where two lines run in parallel, an express may use the other one.
- One-way streets, turn bans and separate carriageways are not known.
- Trains follow the centre line of a route, not their track or platform.
- Abroad there is no network, so cross-border vehicles disappear at the edge of the data.
- The railway network is checked for these stop pairs only. It is still not a general routing graph.

## Alternatives

- **OpenStreetMap with [pfaedle](https://github.com/ad-freiburg/pfaedle):** proven and with one-way streets. The share-alike licence (ODbL) would extend to the published paths, and the paths would not match the federal lines on the map.
- **swissTLMRegio roads:** already a source, but a quarter of the bus stops lie more than 47 m from its roads.
- **SciPy for the path search:** touches the whole graph of 946,000 nodes for every start. Numba compiles a search that stops early, and all buses take about 40 seconds.
