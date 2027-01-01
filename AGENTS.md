# Swiss Atlas

Static map application (`apps/web`) that plays back the public transport timetable, fed by a build-time data pipeline (`pipelines/geo`). Nothing runs on a server.

## Commands

| Task | Command |
|---|---|
| Install web dependencies | `pnpm install` |
| Run the app | `pnpm dev` |
| Web gates | `pnpm lint && pnpm test && pnpm build && pnpm e2e` |
| Pipeline gates (in `pipelines/geo`) | `pixi run lint && pixi run typecheck && pixi run test` |
| Rebuild national data | `pnpm data:build` |
| Rebuild only the emission factors (in `pipelines/geo`) | `pixi run atlas-geo build --emissions` |

`pnpm e2e` tests the last `pnpm build`.

## Rules

- `apps/web/public/data` is generated. Change the pipeline and rebuild; never edit the files.
- `contracts.py` and `contracts.ts` describe the same files. Change both together. The same goes for `transit/export.py` and `features/mobility/data`, for `walking/export.py` and `features/walking/data`, for `roads/export.py` and `features/roads/data`, and for `emissions.py` and `emissionRegisterSchema`.
- Service time follows one rule in two places: `transit/calendar.py` and `features/mobility/engine/time.ts`. Their tests check the same instants.
- Unknown values are omitted, never set to zero or guessed. The inspector says "Not published".
- Everything shown names its source. Wikidata names are aliases, never the displayed name. Mark values this project calculates as derived.
- Do metric work in LV95 (EPSG:2056). WGS84 appears only in exports.
- A new source needs an entry in `data/manifests/sources.json` with verified terms that allow redistribution.
- Map colours live in `features/map/palette.ts`, interface tokens in `styles/tokens.css`.
- The map style is a pure function of state (`features/map/style.ts`). Do not call `addLayer` or `setFilter` elsewhere. The layers for vehicles, their signs, walkers, cars and buildings in `MapController` are the only exceptions.
- Vehicles are scheduled, their positions estimated. Never call them live, tracked or measured, and never draw one without a checked path.
- Line colours come from `colors.json`, never from code. `transit/colors.py` decides which line a colour belongs to; a name alone never does. Leave a line without a colour rather than guess.
- `features/mobility/encoding.ts` is the only place that turns a route into a colour. Published backgrounds are shown unchanged.
- The engine (`features/mobility/engine`) is pure: no React, no MapLibre, no state that changes a result.
- A walk is a trip of `population.bin` with a way. Never add walkers, never change its times, never count it a second time. A trip without a way keeps its reason.
- Streets on the map are what is mapped. Only `walking/profile.py` decides what may be walked, and only in the communes of `walking/config.py`. Do not route on tiles, and do not reuse the walking profile for vehicles.
- A drive is a trip of the population with a car, and one car is one car. Never add drivers, never change planned times, never use weights as numbers of cars. A late car starts late; the plan stays.
- `population.bin` is a sample of one household in fifty with weights. `full/people.bin` has everybody. The numbers of its people come from `full/`, never from the sample.
- Traffic counts are for comparison. Never fit, scale or tune the cars to them.
- Only `roads/profile.py` decides what a car may use, and only in the region of `roads/config.py`. If a tag leaves doubt, leave the road out. Chosen numbers belong in `Assumptions` with a note.
- Cars are simulated. Never call them traffic, live or measured. Name the run: "With jams" or "Free roads". A part of the day that is not loaded is unknown, never zero.
- Regional impact keeps reach (what somebody could do) and trips (what the residents do) apart. Never join them, and never let a search become a trip or an emission.
- Emission factors come from `emissions.json`, never from code. A leg without a factor, a path or a known load has no grams, and its pair is not in the total. Unavailable is not zero.
- Reach is access from a station by train. Never call it access of residents, and never add straight-line walks.
- Only `public/data/full/` and the extract in `data/fixtures` may hold anything from OpenStreetMap. They are under the ODbL; keep the attribution on the map. The folder is not in Git: the app has to work without it.
- Buildings (`features/buildings`) are scenery from swisstopo, loaded by the browser and only on request. They never write to the clock, the population, cars, scenarios or emissions, and no number is attached to a building. Without them, no request and no code of theirs may load.
- The heights of buildings are metres above sea level, and each building is lowered by the ground at its own centre. Never use one offset for a tile, and never give a vehicle a height to lift it above a roof.
- Only the manifests say which tiles of buildings exist. Do not guess addresses, load in advance or crawl.
- The rail layer is geometry. Paths are checked only between the stops of the timetable; do not describe the network as a general routing graph.
