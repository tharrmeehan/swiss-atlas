# Handoff · v0.8.0 Buildings in 3D

**Read first:** [release notes and deployment checks](docs/releases/v0.8.0.md) · [renderer and data decisions](docs/architecture/adr-018-buildings.md) · [backlog](docs/backlog/v0.8.0.md)

Buildings are opt-in scenery from swisstopo. `features/buildings` owns traversal, grounding, drawing and status. `features/map/controller.ts` installs the layer; `features/map/cover.ts` shares its depth with playback renderers without changing motion or hit testing.

Build the public site from the release commit, without the optional untracked `apps/web/public/data/full/` tree. The Vercel production project tracks `main`; use a release branch to validate a preview before updating `main`.

## Data

| | |
|---|---|
| Timetable | feed `20261219`, unchanged |
| Population | build `cb9317ac`, unchanged |
| Buildings | Fetched by the browser from swisstopo; no new generated or bundled data |

## Where things are

| | |
|---|---|
| `apps/web/src/features/impact/engine` | Search, comparison, cohorts, ledger, export. Pure |
| `apps/web/src/features/impact/data` | Register, reader and fictional example |
| `apps/web/src/app/useImpact.ts` | Everything that depends on the page: worker, questions and answers, selection |
| `apps/web/src/features/impact/rendering/points.ts` | What the map draws, coloured in `map/style.ts` |
| `pipelines/geo/src/atlas_geo/emissions.py` | The factor |

## Commands

```sh
pnpm lint && pnpm test && pnpm build && pnpm e2e
(cd pipelines/geo && pixi run lint && pixi run typecheck && pixi run test)
pnpm data:verify
pnpm --filter @swiss-atlas/web benchmark:impact -- --tiers 10000,100000,1000000
(cd pipelines/geo && pixi run atlas-geo build --emissions)   # only the factors
```

## Found on the way, not changed

1. **Two corridors of 0.6.0 name the wrong interchange stations** in the comments of `scenarios/engine/pilot.ts`, and in its backlog. By the national numbers, `8503508` is Dietikon, `8503503` Turgi and `8503502` Siggenthal-Würenlingen, not Killwangen-Spreitenbach, Dietikon and Schlieren. `8507009` is Uttigen and `8507008` Kiesen, not Ostermundigen and Gümligen. Scenario Lab therefore finds no changes in Killwangen-Spreitenbach, Schlieren, Ostermundigen or Gümligen. Correcting the numbers changes published results of 0.6.0. **Decided on 30 December 2026: correct them after 0.8.0 is done, not before.** Names in Regional impact come from the official index and are right.
2. `styles/app.css` uses `--accent` and `--radius-s` for Scenario Lab. No token has these names, so negative numbers there have no colour.
3. The branch `feature/timetable-updates` also adds a partial build to `build.py` and `cli.py`. Both follow the same pattern, but the merge will conflict. `build --timetable` must then accept `bav.public-transport-energy` as unchanged.

## Missing inputs

- **Journeys with several means of transport.** The 0.5.0 of this repository shipped cars instead. Without them there are no switches between modes. The smallest interface is there: `PairedTrip` with `TravelLeg[]` in `impact/engine/dataset.ts` takes any mode, and the example uses three. To reproduce the gap: open **Travelers → Mode before and after**.
- **Walks between homes and stations.** No walking network in Mägenwil, for example. See `walking/config.py`.

## Next smallest action

Correct the interchange stations (item 1), run both corridors again and update the numbers in the notes of 0.7.0. Average reach over an hour instead of one minute is open too.
