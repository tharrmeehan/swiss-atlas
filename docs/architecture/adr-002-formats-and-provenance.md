# ADR 2: PMTiles, pinned sources and committed artifacts

**Status:** accepted for 0.1.0

## Decisions

**Vector tiles in PMTiles archives** for everything on the map, and one JSON index for search and facts. The sources add up to several hundred megabytes; a visitor downloads about 2 MB of tiles for the national view. Three archives separate geography, landscape and mobility, so one can fail without taking the others along.

**tippecanoe without any drop option.** It stops when a tile gets too large. Thinning features automatically would hide data without a trace.

**Every source is pinned by SHA-256** in `data/manifests/sources.json`, together with licence, dates and limits. Downloads count only after the checksum matches.

**Built artifacts are committed** (27 MB). Two federal files are replaced in place by their publisher, so an old edition cannot always be downloaded again. Committing the result keeps a clean checkout runnable and every release reproducible as shipped.

**Small tables are committed as snapshots** in `data/snapshots`, because their services return live results.

## Alternatives

- GeoJSON for all layers: simple, but far too large for communes and land cover.
- A folder with one file per tile: works on hosts without range requests, at the price of thousands of files. This is the way out if the chosen host cannot serve ranges.
- GeoParquet between pipeline steps: a full build takes about 25 seconds, so there is nothing to cache.
- Git LFS: worth a look once the history grows. Each data release adds up to 27 MB.

## Determinism

Two builds from the same sources produce identical files. A test repeats the fixture build and compares checksums. The national build was compared once by hand.
