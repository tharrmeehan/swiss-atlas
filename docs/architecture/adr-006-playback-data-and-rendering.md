# ADR 6: Timetable files and vehicle rendering

**Status:** accepted for 0.2.0

## One file per mode, for the whole year

The feed holds 1.24 million trips and 20 million stop times (1.8 GB of text). Most of it repeats:

- The same journey is listed once per set of service days. Merged where the days do not overlap, 1.18 million trips become 387,000.
- Trips share stop lists (39,000), time profiles (45,000) and legs (90,000).

After that, all 364 days fit into **5.5 MB**. A day does not need a file of its own, so changing the date loads nothing, and seeking works offline once the page is open. Files are split by mode: rail comes first (1.1 MB), buses last (4.1 MB).

## A small binary layout

Each file is gzip around a JSON header and plain little-endian arrays. The browser uses the arrays in place.

| Rail and bus together | Binary | JSON |
|---|---|---|
| Transfer, gzip | 5.3 MB | 6.0 MB |
| Text to parse | 1.0 MB | 36 MB |
| `JSON.parse`, M3 Pro | not measurable | 72 ms, blocking |

Both would then need the same 110 ms to prepare paths and times. The transfer alone would not justify an own format. Avoiding 36 MB of text and a longer blocked page on slow devices does. Arrow or Parquet would add a library larger than the data for a handful of arrays. The reader is `domain/container.ts`, 90 lines.

Files are gzipped by the pipeline and unpacked with `DecompressionStream`, because hosts do not compress unknown file types.

## Evaluation on the main thread

All five modes at 07:42 on a Wednesday, 4,693 vehicles: 0.7 ms per frame. With drawing and the rest of the page it is 3.5 ms. Opening another day: about 50 ms the first time, then less. A worker would add copying and a frame of delay without a gain.

## A custom layer instead of a MapLibre source

`VehicleLayer` uploads one buffer and draws all vehicles in one call.

| 4,700 moving points, M3 Pro | GeoJSON source | Custom layer |
|---|---|---|
| Shown updates | every 17.5 ms | every 16.7 ms |
| Where the work happens | Worker builds tiles, one or more frames later | Main thread, same frame |
| Objects per frame | 4,700 features | none |

MapLibre's own path keeps up on this fast machine, but the worker is then busy all the time. The custom layer also draws oriented shapes without an icon atlas. deck.gl would do the same with a second rendering library.

**Exception to a rule.** The map style stays a function of state. The vehicle layer is code and cannot be part of it, so `MapController` adds it by hand, in one place. It sits below the first label, so names stay readable.

## Fewer frames when nothing moves

At national zoom and normal speed, a train needs seconds to cross one pixel. The loop skips frames until the fastest train would move a quarter of a pixel, but shows at least five per second. With "reduce motion", playback does not start by itself and shows one picture per second.

React is not part of the loop. Components read a small view object that changes five times a second.
