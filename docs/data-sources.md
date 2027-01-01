# Data sources

[`data/manifests/sources.json`](../data/manifests/sources.json) is the machine-readable version with URLs, checksums and limits. The app shows the same information under "Data and sources". Terms were read on 28 December 2026.

| Source | Publisher | Edition | Used for | Terms |
|---|---|---|---|---|
| [swissBOUNDARIES3D](https://www.swisstopo.admin.ch/en/landscape-model-swissboundaries3d) | swisstopo | 1 January 2026 | Borders, names, numbers, areas, population | [OGD swisstopo](https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices): free use, name the source |
| [Railway network](https://opendata.swiss/en/dataset/schienennetz) | Federal Office of Transport | 25 October 2026 | Rail, tram and metro lines | [opendata.swiss BY](https://opendata.swiss/terms-of-use/#terms_by): open use, name the source |
| [Public transport stops](https://www.geocat.ch/geonetwork/srv/eng/catalog.search#/metadata/841d42ff-8177-4e07-a96b-e8e5455ae048) | Federal Office of Transport | 27 December 2026 | Stations and stops | opendata.swiss BY |
| [swissTLMRegio](https://www.swisstopo.admin.ch/en/landscape-model-swisstlmregio) | swisstopo | 2026 | Roads below zoom 11, water, land cover, place names | OGD swisstopo |
| [Timetable 2027, GTFS](https://data.opentransportdata.swiss/en/dataset/timetable-2027-gtfs2020) | Systemaufgaben Kundeninformation SKI for the Federal Office of Transport | 19 December 2026 | All services, stops and times | [Terms of opentransportdata.swiss](https://opentransportdata.swiss/en/terms-of-use/): use and publication free, name the URL, **refresh regularly** |
| [swissTLM3D](https://www.swisstopo.admin.ch/en/landscape-model-swisstlm3d) | swisstopo | February 2026 | All streets and paths from zoom 11 on. Walking networks, with buildings and school grounds. Ways of buses and cableways, tracks where the railway network has a gap | OGD swisstopo |
| [OpenStreetMap, extract for Switzerland](https://download.geofabrik.de/europe/switzerland.html) | OpenStreetMap contributors, extract by Geofabrik | 1 January 2026 | Roads for simulated cars. **Not official** | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/): name the source, derived databases stay under the same licence |
| [Commune directory](https://www.bfs.admin.ch/bfs/de/home/grundlagen/agvch.html) | Federal Statistical Office | 1 January 2026 | Canton codes, completeness check | [OPEN BY](https://statistik.admin.ch/de/nutzungsbedingungen) |
| [Passengers at stations](https://data.sbb.ch/explore/dataset/passagierfrequenz/) | SBB | 2025 and earlier | Passengers per day, label priority | [SBB open data](https://data.sbb.ch/page/licence): cite data.sbb.ch, refresh regularly |
| [Wikidata commune and canton labels](https://www.wikidata.org/wiki/Property:P771) | Wikidata community | 28 December 2026 | Names in other languages | CC0 |
| [Wikidata lake labels](https://www.wikidata.org/wiki/Q23397) | Wikidata community | 28 December 2026 | Names of large lakes in other languages | CC0 |

### Line colours

| Source | Publisher | Edition | Used for | Terms |
|---|---|---|---|---|
| [Timetable 2027, HRDF 5.4](https://data.opentransportdata.swiss/dataset/timetable-54-2027-hrdf) | Systemaufgaben Kundeninformation SKI for the Federal Office of Transport | 18 December 2026 | Colours of 20 lines in and around Lausanne, numbers of 269 lines | [Terms of opentransportdata.swiss](https://opentransportdata.swiss/en/terms-of-use/), as for the timetable |
| [Timetable of the ZVV, GTFS](https://data.stadt-zuerich.ch/dataset/vbz_fahrplandaten_gtfs) | Zürcher Verkehrsverbund and Verkehrsbetriebe Zürich | 14 December 2026 | Colours of trams and buses in the canton of Zürich | CC0 |
| [Line colours, Switzerland](https://github.com/Traewelling/line-colors/blob/c5b5aa5910583f6f6a272fe7e8981ac1a6d9afc8/line-colors-CH.csv) | Träwelling and contributors | 11 December 2026, revision `c5b5aa5` | Colours no official source has. **Not official** | CC0 |

Both timetables cover 13 December 2026 to 11 December 2027, like the one the atlas plays back. The build stops if they do not. The community list states no validity.

| Scheduled trips with a colour | Official | Community | None |
|---|---:|---:|---:|
| Trains | 0.9% | 29.7% | 69.4% |
| Trams and metro | 45.4% | 41.0% | 13.6% |
| Buses | 19.3% | 17.1% | 63.6% |
| Boats | 0% | 40.4% | 59.6% |
| Cableways and funiculars | 4.2% | 5.0% | 90.7% |
| **All** | **17.6%** | **18.7%** | **63.7%** |

The denominator is every scheduled trip of the validity, 60.4 million, including trips the map cannot draw. By lines, 388 of 3,293 have an official colour and 383 one from the community. The largest gaps are the S-Bahn Zürich and regional buses outside the networks listed in [ADR 12](architecture/adr-012-line-colours.md).

Of the 494 rows of the community list, 447 fit a line and 383 are used; for the other 64 there is an official colour. 39 rows name a line the operator does not run in this timetable, 17 of them trams of Zürich under a former operator number. 5 rows belong to a network the line does not run in, and 3 could mean several lines.

### Population

All of these are open data of the Federal Statistical Office (FSO), the mobility survey together with the Federal Office for Spatial Development (ARE). Terms: [OPEN BY](https://statistik.admin.ch/de/nutzungsbedingungen), free use including publication, the source must be named.

| Source | Date | Used for |
|---|---|---|
| [Private households by commune and size](https://www.bfs.admin.ch/asset/en/36836425) | 31 December 2024 | Number of households |
| [Residents by commune, age and household size](https://www.bfs.admin.ch/asset/en/36836424) | 31 December 2024 | Ages. The table by commune, age *and* size only for comparison |
| [Children by year of age and canton](https://www.pxweb.bfs.admin.ch/pxweb/de/px-x-0102010000_101/) | 31 December 2024 | Children too young for school |
| [Employment by commune and sector](https://www.pxweb.bfs.admin.ch/pxweb/de/px-x-0602010000_102/) | 2024 | Destinations of errands, leisure and education; comparison of places of work |
| [Commune changes](https://www.bfs.admin.ch/bfs/de/home/grundlagen/agvch.html) | 18 October 2020 to 1 January 2026 | Moves older tables to today's communes |
| [Commuter matrix](https://www.bfs.admin.ch/asset/en/27885394) | December 2020 | Commune of work |
| [Commuters by canton](https://www.bfs.admin.ch/asset/en/36351620) | 2024 | Commuters to work and education; comparison of canton of work |
| [Labour market status by age and canton](https://www.bfs.admin.ch/asset/en/36347233) | 2024 | Who works |
| [Length of the way to work](https://www.bfs.admin.ch/asset/en/36351624) | 2024 | Comparison only |
| [People on the move by hour and purpose](https://www.bfs.admin.ch/asset/en/24267608) | 2021 | When trips start |
| [People on the move by hour and weekday](https://www.bfs.admin.ch/asset/en/24267486) | 2021 | Comparison only |
| [Trips by purpose, Monday to Friday](https://www.bfs.admin.ch/asset/en/24267610) | 2021 | Trips and distances for errands and leisure, trips to work |
| [People who leave home](https://www.bfs.admin.ch/asset/en/24267764) | 2021 | Outings at older ages; comparison with the weekday total from a [second table](https://www.bfs.admin.ch/asset/en/24267482) |
| [Trips to education by age](https://www.bfs.admin.ch/asset/en/24267753) | 2021 | Distances to education |

The commuter matrix is downloaded like the map sources. The other tables are small extracts in `data/snapshots`, cut by `pixi run atlas-geo snapshot-statistics`.

The raw matrix has 449,720 data rows across years and perspectives. We use the residence side only. The [normalised extracts](../data/snapshots) have the following row counts, excluding headers but including totals where present:

| Register or survey | Rows | Unit |
|---|---:|---|
| Households / residents | 2,142 / 21,420 | Households by size / people by size and age |
| Children / jobs | 27 / 2,131 | People / jobs, not workers |
| Commune changes | 148 | Old to new FSO number |
| Commuters / employment / commute length | 27 / 104 / 12 | People / people by age / shares and means in km or minutes |
| Hour by purpose / hour on weekdays | 24 / 24 | Share travelling at least briefly in that hour |
| Weekday trips / education trips / mobile persons | 8 / 4 / 9 | Trips, km and minutes per person / education travel by age / percentages |

For weekday rates and distance the model pools errands, business, escort and other trips. It adds trips and person-kilometres **before** dividing. The hourly curves describe people on the move, not departure records.

### Loaded by the browser, only on request

These are not part of the build and not in `sources.json`. The browser of a visitor who switches the layer on asks swisstopo directly, which thereby learns which part of the country is looked at. The atlas stores and passes on nothing. Terms were read on 1 January 2027.

| Layer | Service | Edition | Terms |
|---|---|---|---|
| Terrain relief | Map service `ch.swisstopo.swissalti3d-reliefschattierung` | The current one | OGD swisstopo |
| 3D buildings | [3D Tiles](https://docs.geo.admin.ch/visualize-data/3d-tiles.html) `ch.swisstopo.swissbuildings3d.3d`, from `https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/tileset.json` | The one the manifest names, `20261116` when this was written. swissBUILDINGS3D 3.0 Beta, and 2.0 where 3.0 is missing | OGD swisstopo, [terms of the federal geoportal](https://www.geo.admin.ch/en/general-terms-of-use-fsdi) |
| Ground under the buildings | [Terrain service](https://docs.geo.admin.ch/visualize-data/terrain-service.html) `ch.swisstopo.terrain.3d`, from `https://3d.geo.admin.ch/ch.swisstopo.terrain.3d/v1/layer.json` | The one the service names, `20250101` | The same |

**Fair use.** The terms allow free use in web applications and ask for moderate use, without automatic bulk queries. They name an average of 20,000 users a day as the limit for applications. An atlas with more visitors has to talk to swisstopo first. The service sends files with permission to keep them for three hours, which browsers do.

**Limits of the buildings.** New, demolished and very small ones can be missing or out of date. Where no model is published, for example abroad, the map stays empty and says so: that does not mean that nobody lives there. The heights of single buildings are published, the plane they stand on is not: the map has no relief, see [ADR 18](architecture/adr-018-buildings.md).

## How sources are joined

Joins use official numbers, never names. The one exception are the line colours of the community list, see [ADR 12](architecture/adr-012-line-colours.md).

- Communes and cantons: FSO number.
- Stops to communes: the commune number in the stops file. All stops lie within 100 m of the commune they name.
- Stops to passenger counts: national stop number.
- Timetable stops to stops and stations: national stop number. Checked with the location: 99.99 % lie within 500 m of each other, half of them within 10 m.
- Statistics to communes: FSO number. Communes that merged since are added up with the official list of changes; 148 former numbers of the matrix are affected. None was split.
- Rail sections to operators: company number.
- Names in other languages: FSO number for communes, ISO code for cantons. Lakes have no shared number, so a label must lie inside the lake and its recorded area must fit within 15 percent.

## Reference dates

**Population** is the permanent resident population on 31 December 2024, on the boundaries of 1 January 2026. swisstopo publishes both together, and [its release notes](https://www.swisstopo.admin.ch/dam/de/sd-web/GatZCn3GD5L7/swissBOUNDARIES3D_Release2026-DE.pdf) state the date. No own mapping between years is involved.

**Residents in private households** are 8,861,257 of these 9,051,029. The other 189,772 live in homes, prisons and similar institutions, or are not assigned to a household. The population model leaves them out.

**The population mixes years**, because no single one has everything: register and structural survey 2024, commuter matrix 2020, mobility survey 2021. The last two were collected during the pandemic.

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

## Hidden and missing values

- **Counts from 1 to 3** are hidden by the publisher: 440 household cells and 118 age cells of the communes. The model uses 2 in their place. It never calculates the hidden number from totals, and never treats it as zero.
- **Small routes in the commuter matrix** are hidden as well: for 263,730 of 4,279,437 employees only the canton of work is given, for another 20,086 not even that. In the app they work in "an unnamed commune".
- **A commune without a value** in a table stops the build where the model needs it.

## Streets and paths

swissTLM3D lists 2,096,588 streets and paths open in December 2026, 260,867 km with Liechtenstein. The map shows 258,383 km of them:

| Class | Width | km |
|---|---|---:|
| Motorways, expressways, ramps, service roads | | 4,251 |
| Wide roads | over 8.2 m | 2,563 |
| Roads | 6.2 to 8.2 m | 10,219 |
| Streets | 4.2 to 6.2 m | 31,216 |
| Narrow streets | 2.8 to 4.2 m | 41,957 |
| Tracks | 1.8 to 2.8 m | 113,431 |
| Paths | under 1.8 m | 52,735 |
| Signposted routes without a visible path | | 1,719 |
| Axes across squares, virtual links | | 293 |

Left out: 141 via ferratas, 33 car trains and car ferries, and 13,049 pieces outside Switzerland.

**This is what is mapped, not every way that exists.** The catalogue of the source leaves out ways between houses in settlements, most pieces under 50 m in towns and under 200 m elsewhere. It has no pavements, crossings, stairs inside buildings or rights of way. 36% of the length has a published street name; the app says "Not published" for the rest.

Nine road numbers of swissTLMRegio, such as H123, have no counterpart in swissTLM3D. These roads are found at lower zoom and have no number in detail.

Terms were read on 28 December 2026: free use including publication and commercial use, with "© swisstopo". That covers the tiles and networks made from it. No key, no request limits, no map service is used.

## Roads for simulated cars

swissTLM3D has no turn bans and no speed limits, so the driving network comes from OpenStreetMap ([ADR 13](architecture/adr-013-road-network.md)). For Switzerland and a 15 km strip around it:

| | |
|---|---:|
| Roads a car may use | 70,543 km |
| with a mapped speed limit | 45% |
| Turn restrictions that are applied | 9,999 of 12,287 |
| of these over a connecting road | 265 |
| Barriers that close a road | 2,467 |

| Left out | km |
|---|---:|
| Tracks | 99,309 |
| Service roads | 29,855 |
| Destination traffic only | 2,135 |
| Access restricted | 1,781 |
| Pedestrian areas | 682 |
| Access or direction depends on the time | 508 |
| Reversible, for buses only, class not recorded | 17 |

**Licence.** Everything in the folder `full` of the published data and the extract in `data/fixtures` are derived from OpenStreetMap and stay under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Whoever changes and publishes them has to keep that licence. The other files do not contain OpenStreetMap data. The map names "© OpenStreetMap contributors" whenever cars or their roads are shown. Terms were read on 28 December 2026, at [openstreetmap.org/copyright](https://www.openstreetmap.org/copyright) and Geofabrik.

The extract is 519 MB, is only read by the build and is not in the repository. The one of 1 January stays available for good.

### Figures about cars

| Source | Publisher | Edition | Used for | Terms |
|---|---|---|---|---|
| [Drives and distance at the wheel](https://www.bfs.admin.ch/asset/en/24267703) | Federal Statistical Office and Federal Office for Spatial Development | Mobility survey 2021 | How often who drives, by purpose, age, region and kind of commune | [OPEN BY](https://statistik.admin.ch/de/nutzungsbedingungen) |
| [Registered passenger cars](https://statistik.admin.ch/de/asset/36410727) | Federal Statistical Office and Federal Roads Office | 30 September 2025 | Private cars per commune | OPEN BY |
| [Communes by degree of urbanisation and region](https://www.agvchapp.bfs.admin.ch/) | Federal Statistical Office | 1 January 2026 | Groups of the survey | OPEN BY |
| [Automatic road traffic counts](https://opendata.swiss/en/dataset/strassenverkehrszahlung-ubergeordnetes-netz) | Federal Roads Office | Averages of 2025 | Only to compare the result | [OPEN](https://opendata.swiss/en/terms-of-use#terms_open): open use |

The survey took place during the pandemic. It counts stages, so a trip with a stop can count twice.

## Emissions of trains

| Source | Publisher | Edition | Used for | Terms |
|---|---|---|---|---|
| [Energy figures of public transport 2020 to 2024](https://www.bav.admin.ch/de/energiekennzahlen-oev) | Federal Office of Transport | 10 April 2026 | Grams of CO₂e per passenger-km by rail in [Regional impact](architecture/regional-impact.md#the-factor-and-its-limits) | Opendata OPEN: open use, stated for this file in the [national data catalogue I14Y](https://www.i14y.admin.ch/en/catalog/datasets/BAVdata-0031). Read on 30 December 2026 |

The workbook has emissions and passenger kilometres by means of transport and year. `data/snapshots/bav-public-transport-2020-2024.csv` keeps both tables with the cell of every figure. Its server refuses clients without a name, so the cutter introduces itself.

## What this project calculates

- **All fictional residents, households and trips.** Classified as `synthetic`. See the [model card](model-card/population-v0.3.0.md).
- **Distances between communes** in the population model: straight line between settlement centres times 1.3.

- **Vehicle positions:** interpolated between planned times along a derived path, see [ADR 5](architecture/adr-005-paths.md). Never a measurement.
- **Vehicle paths:** no source publishes them.
- **Walks:** places, ways and positions of fictional residents on foot, see [ADR 11](architecture/adr-011-walks.md). Classified as `synthetic`.
- **Drives:** who drives, routes, times and positions of simulated cars, see [ADR 15](architecture/adr-015-every-car.md). Classified as `synthetic`. Speeds, times lost at junctions, capacities and jams are modelled.
- **Regional impact:** stations in reach, delays and shares of emissions under a hypothetical change, see the [method](architecture/regional-impact.md). The emission factor is one published figure divided by another.
- **Density:** population divided by official area without lakes.
- **Lake areas and road lengths:** measured on generalised geometry, therefore approximate and marked as such.
- **Rail, tram or metro:** the source has no such field. Each operator's network gets the mode that most of its stops serve. Mixed operators are assigned as a whole; the Waldenburg railway, for example, counts as tram because BLT mainly runs trams.
- **Station rank** for labels: from passenger counts. Stations without a published count rank lower, which says nothing about their importance.

## Left out

- Territory outside Switzerland, including Liechtenstein, except for whole border lakes.
- Operating points without passengers, such as junctions and sidings.
- Roads under construction and the smallest streams.

- Thirteen stations with an SBB passenger count that the stops file no longer lists as passenger stops, for example Ligerz.

`data/reports/build.json` has the exact number for every step.

## Test extract

`data/fixtures` holds ten extracts for Appenzell Ausserrhoden and Appenzell Innerrhoden, under the same terms as the originals. The commuter matrix is cut to people who live there. The small population tables are used whole. The timetable extract has the trains of Appenzeller Bahnen, the buses of Herisau, one on-request bus and one cable car. The HRDF extract has all lines but only the journeys of these operators, the one of the ZVV all routes and no trips. swissTLM3D is cut to their surroundings and to Herisau, where the extract has walks, with streets, buildings and school grounds. The one of OpenStreetMap covers Herisau and 2 km around it, without tracks and service roads. `pixi run atlas-geo make-fixture` cuts the extracts again. Invented timetables and hand-built fictional families are confined to tests.
