# ADR 18: Buildings in 3D

**Status:** accepted for 0.8.0. Measurements are in the [release notes](../releases/v0.8.0.md).

## Context

Around a station, a map from above says little about how a place looks. swisstopo publishes models of all buildings of the country as [3D Tiles](https://docs.geo.admin.ch/visualize-data/3d-tiles.html), free of charge. They are far too large to be part of the atlas, which is flat, has no server, and by default asks nobody but its own host.

## What the source is

Read from the service itself on 1 January 2027, edition `20261116`.

| | |
|---|---|
| Sets | swissBUILDINGS3D 3.0 Beta, and 2.0 where 3.0 is not finished. At the border between them, 210 of 26,899 tiles of 2.0 also hold buildings of 3.0 |
| Hierarchy | 776,300 nodes in 33 nested manifests, 442,412 tiles at the ends. Nothing in between has a mesh: **there is one level of detail** |
| Meshes | `b3dm` with Draco, positions from the centre of the earth, no transforms, no textures |
| Tiles | About 130 m wide in 3.0 and 660 m in 2.0 |
| Heights | Metres above sea level (LN02), stored where the format expects heights above the ellipsoid. The top of a tile equals the published `DACH_MAX` to the centimetre |
| Numbers of buildings | Packed with a loss. They come back as 2.9998 and have to be rounded, or corners move to the neighbour |
| Cost of a look | A manifest is 5 to 11 MB of JSON, 0.8 to 1.6 MB on the way. The one for Zürich is sent uncompressed, 11 MB |

## Decisions

1. **The browser asks swisstopo directly, and only on request.** This is the second exception to [ADR 1](adr-001-static-first.md), after the relief. The layer is off by default, and its code, worker and decoder are only loaded with the first building. The list of sources says that swisstopo learns which part of the country somebody looks at. Nothing is stored, copied or passed on by the atlas.

2. **A small renderer of our own, in a worker.** Two maintained ones were weighed. Sizes are minified and gzipped, without the decoder that all three need (60 kB).

   | | Size | Why not |
   |---|---:|---|
   | `3d-tiles-renderer` 0.5.5 with three.js | 184 kB | Reads the manifests on the main thread. Lowering single buildings would have to happen there, too. Its strength, choosing between levels of detail, has nothing to choose here |
   | deck.gl 10 `Tile3DLayer` with loaders.gl | 1,090 kB | The same, and larger than the whole map |
   | **Own: worker 20 kB, layer 4 kB** | **24 kB** | We have to maintain it. It reads what this source publishes and refuses the rest |

   Neither of the two was tried inside the map. Their sizes were measured, the other reasons follow from how they work.

   The one new dependency is Google's Draco decoder, `draco3dgltf`.

3. **Every building is lowered by the ground at its own centre.** The map has no relief, and adding one would put roads, trains and people under the ground. swisstopo measures the height of a building from the ground at its centre, so this height stays as published. The ground comes from the federal [terrain service](https://docs.geo.admin.ch/visualize-data/terrain-service.html), which uses the same heights. What lies below is cut off: by its documentation, the source sinks walls to 3 m under the lowest ground.

   What is lost is the height between neighbours on a slope. A church on a hill stands on the same plane as the houses below it. One offset for a whole tile would have kept that and buried or lifted everything else.

4. **Buildings are a picture that is laid over the ground.** They are drawn into a framebuffer of their own and pasted below everything that was chosen: selections, journeys, stations, names. MapLibre's depth and stencil are never touched. While the camera stands still, a playing clock reuses the picture. An analysis can fade all of them at once without showing what is inside.

5. **What moves fades behind buildings and never disappears.** Vehicles, walkers and cars compare themselves with the depth of that picture and keep 30% where a building covers them. A selected one is always drawn in full. They stay on the ground: no train gets an invented height. Clicks work as before.

6. **Zoom decides, because detail cannot.** Without coarser levels, a city at zoom 14 would be a thousand tiles. Buildings appear from zoom 15 on and stay until 14.6. Nearer ones come first, and a limit on triangles leaves out the farthest. They fade at the edge, so that the end of what is loaded does not look like the end of the town.

7. **The wish and the result are two things.** The switch is a layer like any other, in the link and in the state. What became of it is a status of its own. "Visible" needs buildings on the screen, "no models published here" needs an answer from the manifest, and a failure never looks like an empty place.

8. **Patience with a public service.** At most 8 requests at a time and 3 while the map moves, three attempts with growing and random waits, a pause for all files when the service asks for one, and no further requests after 8 failures in a row. Files that are out of view are no longer waited for. The cache of the browser does the rest. Nothing is loaded in advance.

## Consequences

- Buildings are scenery. Nothing of them reaches the clock, the population, the cars, scenarios or emissions.
- Without swisstopo there are no buildings, and everything else works.
- If swisstopo changes the format, the layer says that it cannot be shown. The edition is chosen by swisstopo and named nowhere in the code.
- A host that restricts connections (`Content-Security-Policy`) has to allow `https://3d.geo.admin.ch` and WebAssembly.
- Simplified blocks from footprints were not needed as a fallback. swissTLM3D has the outlines, but publishes no height of the buildings.

## Rejected

- **Tiles of our own.** They would be a copy of 10 to 20 GB, estimated from 683 tiles, that is outdated with the next edition.
- **Guessing tile addresses.** The names look like a grid, and would save the manifests. The documentation asks to use the hierarchy, and only it knows what exists.
- **The published ground height** (`GELAENDEPUNKT`) instead of the terrain. Version 2.0 does not have it, nor have roofs over platforms, which would then lie on the tracks.
