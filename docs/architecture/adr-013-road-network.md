# ADR 13: A driving network from OpenStreetMap

**Status:** accepted for 0.4.0

## Source

A car needs one-way streets, turn bans, barriers and speed limits. swissTLM3D has no turn bans and no limits, and it does not say for 370,000 of its 2.1 million pieces whether they are one-way. OpenStreetMap has all of them.

[ADR 10](adr-010-streets.md) decided against OpenStreetMap for the map of streets, because its licence extends to derived databases. That still holds there. For cars there is no other source, so the licence stays where the data goes: **`roads.json`, `roads.bin`, `roads-*.bin` and `roads.pmtiles` are under the ODbL.** They hold trip numbers, but no other file holds anything of OpenStreetMap.

**Edition:** 1 January 2026, the date of the borders in the atlas. Geofabrik keeps the extracts of 1 January for good; daily ones disappear after some days and monthly ones after some time.

The two street networks lie metres apart in places. The blue lines of the cars therefore do not always hit the white streets exactly.

## Search: our own, 200 lines

| | OSRM 26.10 | Own search with Numba |
|---|---|---|
| Installation | Not on conda-forge, a second toolchain or a container | Already there for buses and walks |
| Preparation | 66 s, all of Switzerland | 9 s, Aargau and 15 km |
| 11,000 routes | Not measured | 1.2 s |
| Turn bans over a connecting road | Yes | Yes |
| Name of each piece of road | Nodes of OpenStreetMap; parallel roads have to be told apart afterwards | Way and positions, by construction |
| Time lost at every junction | Only in the total | Per junction, which the playback needs |

OSRM was run as an independent check. Of 4,000 random routes in Aargau, the median length is the same to five digits, and 76% differ by less than 5%. Half of the durations lie between 98% and 105% of those of OSRM. The rest comes from other speeds, and from roads for destination traffic, which OSRM may use at the ends.

**Method.** A*, on directed edges instead of nodes, because a turn ban concerns two edges. A ban over a connecting road makes an extra copy of that road which remembers where the car came from. All costs are whole milliseconds. A second, simple solver in the tests agrees on 600 random routes in networks with one-way streets, bans, signals and gaps.

## What a car may use

- The most specific access tag decides: `motorcar`, then `motor_vehicle`, `vehicle`, `access`, each also per direction.
- **Left out** and counted in kilometres: service roads and tracks, pedestrian areas, private roads, roads for destination traffic, and roads whose access or direction depends on the time.
- Destination traffic could be allowed at the ends of a drive. Leaving it out is the careful choice: nobody starts or arrives there.
- A gate, bollard or block without a tag that opens it closes the road at that point. Its two sides stay reachable.
- A turn ban that holds only at certain hours is taken as permanent.
- A mandatory turn into a road that is closed to cars leaves no way at all. It never makes another turn legal.
- Turning back is possible only where a road ends.
- Bridges and tunnels meet other roads only at a common point of the source.

## Speeds

Modelled speed is a share of the mapped limit, 66% in residential streets and 92% on motorways. Half of the length has no mapped limit; the kind of road decides there, and the app says "Not mapped". Turns cost 2 to 6 seconds, a signal 12. These numbers are chosen, not measured.

## Where the region ends

Roads are read 15 km beyond the canton. A route that comes within a kilometre of the edge, or leaves Switzerland, is refused, because a better one may lie outside. None does. With 30 km instead of 15, not one of 9,285 routes changed.

At least 95% of the streets among buildings must be reachable from everywhere and have a way out. Aargau has 97.9%.

## Limits

- Height, width and weight limits, lanes, temporary closures and fords are not read.
- 18 of 4,079 restrictions are incomplete in the source and are not used. 672 have no effect, mostly because the movement is closed anyway.
- A signal mapped both at the stop line and at the junction counts twice.
- Slopes and curves do not slow a car down.
