# Data sources

`data/manifests/sources.json` is the machine-readable version with URLs, checksums and limits. The app shows the same information under "Data and sources". Terms were read on 28 December 2026.

| Source | Publisher | Edition | Used for | Terms |
|---|---|---|---|---|
| [swissBOUNDARIES3D](https://www.swisstopo.admin.ch/en/landscape-model-swissboundaries3d) | swisstopo | 1 January 2026 | Borders, names, numbers, areas, population | [OGD swisstopo](https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices): free use, name the source |
| [Railway network](https://opendata.swiss/en/dataset/schienennetz) | Federal Office of Transport | 25 October 2026 | Rail, tram and metro lines | [opendata.swiss BY](https://opendata.swiss/terms-of-use/#terms_by): open use, name the source |
| [Public transport stops](https://www.geocat.ch/geonetwork/srv/eng/catalog.search#/metadata/841d42ff-8177-4e07-a96b-e8e5455ae048) | Federal Office of Transport | 27 December 2026 | Stations and stops | opendata.swiss BY |
| [swissTLMRegio](https://www.swisstopo.admin.ch/en/landscape-model-swisstlmregio) | swisstopo | 2026 | Roads, water, land cover, place names | OGD swisstopo |
| [Timetable 2027, GTFS](https://data.opentransportdata.swiss/en/dataset/timetable-2027-gtfs2020) | Systemaufgaben Kundeninformation SKI for the Federal Office of Transport | 19 December 2026 | All services, stops and times | [Terms of opentransportdata.swiss](https://opentransportdata.swiss/en/terms-of-use/): use and publication free, name the URL, **refresh regularly** |
| [swissTLM3D](https://www.swisstopo.admin.ch/en/landscape-model-swisstlm3d) | swisstopo | February 2026 | Ways of buses and cableways, tracks where the railway network has a gap. Not drawn on the map | OGD swisstopo |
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
- Timetable stops to stops and stations: national stop number. Checked with the location: 99.99 % lie within 500 m of each other, half of them within 10 m.
- Rail sections to operators: company number.
- Names in other languages: FSO number for communes, ISO code for cantons. Lakes have no shared number, so a label must lie inside the lake and its recorded area must fit within 15 percent.

## Reference dates

**Population** is the permanent resident population on 31 December 2024, on the boundaries of 1 January 2026. swisstopo publishes both together, and [its release notes](https://www.swisstopo.admin.ch/dam/de/sd-web/GatZCn3GD5L7/swissBOUNDARIES3D_Release2026-DE.pdf) state the date. No own mapping between years is involved.

**The 2027 edition is already published.** It takes effect on 1 January 2027, replaces 16 communes with 4 new ones (2,110 become 2,098) and carries the population of 31 December 2025. This release uses the 2026 edition because it was in force when it was built, and because the stops file refers to the 2026 commune numbers. The steps for updating are in the [runbook](releases/v0.1.0.md#update-the-data).

## The timetable

- **Validity:** 13 December 2026 to 11 December 2027, 364 days. Outside of it the app shows nothing and says so.
- **Planned times only.** No delays, cancellations or short-notice changes.
- **Duty to refresh.** Clause 5.2 of the terms asks users to update the data as often as the source, which is about twice a week. This project publishes a fixed snapshot and names its edition. Anyone who runs a public copy should schedule the [update](releases/v0.2.0.md#update-the-timetable) or agree on something else with the publisher.
- **Redistribution:** the terms allow processing and publishing. The raw feed is not part of the repository, only compact files made from it and a small extract for tests.
- **Identifiers** of trips and services change with every edition. A link to a journey therefore names the edition and is ignored with another one.

What happens to the 1,244,091 trips of the feed:

| | Trips |
|---|---|
| Only an interval, no departure times | 1,717 |
| Never call in Switzerland | 57,910 |
| Rejected as invalid | 0 |
| **Used** | **1,184,464** |

Together they stand for 60.4 million journeys a year. 95.6 % are drawn from start to end, 3.3 % in part, 0.7 % not at all, and 0.4 % run only on request. The app shows these numbers for every day under "Data and sources".

## What this project calculates

- **Vehicle positions:** interpolated between planned times along a derived path, see [ADR 5](architecture/adr-005-paths.md). Never a measurement.
- **Vehicle paths:** no source publishes them.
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

`data/fixtures` holds small extracts of the six large sources for the cantons of Appenzell Ausserrhoden and Appenzell Innerrhoden, in the original schema and under the same terms. The timetable extract has the trains of Appenzeller Bahnen, the buses of Herisau, one on-request bus and one cable car. Invented timetables exist only inside the tests and are never published. `pixi run atlas-geo make-fixture` cuts them again.
