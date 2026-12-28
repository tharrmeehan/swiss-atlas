# Data sources

`data/manifests/sources.json` is the machine-readable version with URLs, checksums and limits. The app shows the same information under "Data and sources". Terms were read on 28 December 2026.

| Source | Publisher | Edition | Used for | Terms |
|---|---|---|---|---|
| [swissBOUNDARIES3D](https://www.swisstopo.admin.ch/en/landscape-model-swissboundaries3d) | swisstopo | 1 January 2026 | Borders, names, numbers, areas, population | [OGD swisstopo](https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices): free use, name the source |
| [Railway network](https://opendata.swiss/en/dataset/schienennetz) | Federal Office of Transport | 25 October 2026 | Rail, tram and metro lines | [opendata.swiss BY](https://opendata.swiss/terms-of-use/#terms_by): open use, name the source |
| [Public transport stops](https://www.geocat.ch/geonetwork/srv/eng/catalog.search#/metadata/841d42ff-8177-4e07-a96b-e8e5455ae048) | Federal Office of Transport | 27 December 2026 | Stations and stops | opendata.swiss BY |
| [swissTLMRegio](https://www.swisstopo.admin.ch/en/landscape-model-swisstlmregio) | swisstopo | 2026 | Roads, water, land cover, place names | OGD swisstopo |
| [Commune directory](https://www.bfs.admin.ch/bfs/de/home/grundlagen/agvch.html) | Federal Statistical Office | 1 January 2026 | Canton codes, completeness check | [OPEN BY](https://statistik.admin.ch/de/nutzungsbedingungen) |
| [Passengers at stations](https://data.sbb.ch/explore/dataset/passagierfrequenz/) | SBB | 2025 and earlier | Passengers per day, label priority | [SBB open data](https://data.sbb.ch/page/licence): cite data.sbb.ch, refresh regularly |
| [Wikidata commune and canton labels](https://www.wikidata.org/wiki/Property:P771) | Wikidata community | 28 December 2026 | Names in other languages | CC0 |
| [Wikidata lake labels](https://www.wikidata.org/wiki/Q23397) | Wikidata community | 28 December 2026 | Names of large lakes in other languages | CC0 |

Terrain relief is not part of the build. When switched on, it is loaded from the swisstopo map service `ch.swisstopo.swissalti3d-reliefschattierung`.

## How sources are joined

Joins use official numbers, never names.

- Communes and cantons: FSO number.
- Stops to communes: the commune number in the stops file. All stops lie within 100 m of the commune they name.
- Stops to passenger counts: national stop number.
- Rail sections to operators: company number.
- Names in other languages: FSO number for communes, ISO code for cantons. Lakes have no shared number, so a label must lie inside the lake and its recorded area must fit within 15 percent.

## Reference dates

**Population** is the permanent resident population on 31 December 2024, on the boundaries of 1 January 2026. swisstopo publishes both together, and [its release notes](https://www.swisstopo.admin.ch/dam/de/sd-web/GatZCn3GD5L7/swissBOUNDARIES3D_Release2026-DE.pdf) state the date. No own mapping between years is involved.

**The 2027 edition is already published.** It takes effect on 1 January 2027, replaces 16 communes with 4 new ones (2,110 become 2,098) and carries the population of 31 December 2025. This release uses the 2026 edition because it was in force when it was built, and because the stops file refers to the 2026 commune numbers. The steps for updating are in the [runbook](releases/v0.1.0.md#update-the-data).

## What this project calculates

- **Density:** population divided by official area without lakes.
- **Lake areas and road lengths:** measured on generalised geometry, therefore approximate and marked as such.
- **Rail, tram or metro:** the source has no such field. Each operator's network gets the mode that most of its stops serve. Mixed operators are assigned as a whole; the Waldenburg railway, for example, counts as tram because BLT mainly runs trams.
- **Station rank** for labels: from passenger counts. Stations without a published count rank lower, which says nothing about their importance.

## Left out

- Territory outside Switzerland, including Liechtenstein, except for whole border lakes.
- Operating points without passengers, such as junctions and sidings.
- Minor local roads, roads under construction and the smallest streams.

- Thirteen stations with an SBB passenger count that the stops file no longer lists as passenger stops, for example Ligerz.

`data/reports/build.json` has the exact number for every step.

## Test extract

`data/fixtures` holds small extracts of the four large sources for the cantons of Appenzell Ausserrhoden and Appenzell Innerrhoden, in the original schema and under the same terms. `pixi run atlas-geo make-fixture` cuts them again.
