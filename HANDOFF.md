# Handoff · v0.6.0 Scenario Lab (P0 complete)

**Milestone:** v0.6.0 · Scenario Lab (`ATL-0600`) — **All P0 work packages (WP 01–12, 15) complete and verified locally.** Optional P1/P2 work packages (`ATL-0613`, `ATL-0614`) remain deferred unless explicitly requested.

**Git state:** v0.5.0 (`0589573`–`b08b622`), Checkpoint 1 (`1d1bbe7`) and Checkpoint 2 (`2697a31`) are committed locally on `main` (not pushed). Checkpoint 3 changes are verified in the working tree, ready for review/commit.

## Data versions & pilot baseline

- **Timetable:** `transit.json` feed `20261219` (`2026-12-13` to `2027-12-11`), `transit-rail.bin`
- **Synthetic population:** `population.bin` build `cb9317ac` (model `2.0`, seed `20241231`)
- **Road network (optional, outside Git):** `full/network.bin` build `c94c3b13`
- **Pilot baseline ID:** `20261219:cb9317ac:baden-maegenwil-zurich-rail-v1` (Wednesday `2027-01-13`, planner `0.6.0`)
- **Example scenario file:** [data/examples/scenario-baden-s19-cancel.json](data/examples/scenario-baden-s19-cancel.json)

## Completed work packages (P0)

| Key | Work package | Status & evidence |
|---|---|---|
| `ATL-0601`–`0604` | Checkpoint 1: Pilot audit, frozen baseline & schema, cancellation, map comparison | Done (`1d1bbe7`) |
| `ATL-0605`–`0608` | Checkpoint 2: Delay transfers, timed road closures, household cars & rollback, paired ledgers & Fixtures A–D | Done (`2697a31`) |
| `ATL-0609` | Complete map editor & linked results | Done. [ScenarioPanel.tsx](apps/web/src/features/scenarios/ui/ScenarioPanel.tsx), [useScenarios.ts](apps/web/src/app/useScenarios.ts), [pilotRoads.ts](apps/web/src/features/scenarios/engine/pilotRoads.ts), [RiderDetails.tsx](apps/web/src/features/scenarios/ui/RiderDetails.tsx) — all 3 P0 edits interactive on map |
| `ATL-0610` | Export, import & reproduce a run | Done. [io.ts](apps/web/src/features/scenarios/engine/io.ts), [io.test.ts](apps/web/tests/scenarios/io.test.ts), [scenario-baden-s19-cancel.json](data/examples/scenario-baden-s19-cancel.json) |
| `ATL-0611` | Verify performance & scaling | Done. [scale.ts](apps/web/src/features/scenarios/engine/scale.ts), [benchmark-scenarios.mjs](apps/web/scripts/benchmark-scenarios.mjs), [scale.test.ts](apps/web/tests/scenarios/scale.test.ts) — 10k, 100k & 1M tiers verified locally |
| `ATL-0612` | Inspect static release & regressions | Done. [scenarios.spec.ts](apps/web/e2e/scenarios.spec.ts), [mobile.spec.ts](apps/web/e2e/mobile.spec.ts), `docs/images/scenario-{cancel,delay,road,mobile}.webp` |
| `ATL-0615` | Release notes & analytics handoff | Done. [docs/releases/v0.6.0.md](docs/releases/v0.6.0.md), [README.md](README.md), [CHANGELOG.md](CHANGELOG.md), [population-v0.3.0.md](docs/model-card/population-v0.3.0.md) |
| `ATL-0613`–`0614` | Optional P1/P2 (combined edits, extra departures, WFH, MATSim) | Deferred pending explicit user sign-off |

## Launch & verification commands

```sh
pnpm dev                                                        # interactive dev server
pnpm lint && pnpm test && pnpm build                            # static checks, unit tests & production build
pnpm --filter @swiss-atlas/web benchmark:scenarios -- --tiers 10000,100000
pnpm --filter @swiss-atlas/web benchmark:scenarios -- --tiers 1000000
pnpm --filter @swiss-atlas/web exec playwright test --workers=2 # full E2E suite (102 browser tests)
```

## Verification evidence (final P0 gates)

- `pnpm lint`: ESLint + Prettier clean
- `pnpm build`: TypeScript + Vite production build clean (static bundle, zero server)
- `pnpm test`: **369/369** passed across 30 test files (including Fixtures A–D, real pilot + `network.bin`, JSON/CSV round trip, example scenario import, and 10k scaling digest check)
- `benchmark:scenarios`: **10k / 100k / 1M** tiers all matched full vs indexed digests (`a1f4bca8`, `52443863`, `d4c95d3b`); 1M tier indexed warm `0.054 ms` vs full `1.569 ms`, seek p95 `2.855 ms`, `32.44 MB` typed arrays (`53.6 MB` RSS)
- `playwright test --workers=2`: **102/102** browser tests passed (all existing atlas, colours, mobility, population, walking, roads, mobile + 4 new desktop & 1 new mobile Scenario Lab tests, light & dark axe accessibility)
- Pipeline gates (`pipelines/geo`): unchanged since v0.5.0 (`pixi run lint && pixi run typecheck && pixi run test`: 350 tests passed)

## Next action (pending user decision)

1. Review and commit Checkpoint 3 (`WP 09–12, 15`) on `main` (and optionally tag/push v0.6.0).
2. Decide whether to stop at P0 sign-off or proceed to optional P1 (`ATL-0613`) / P2 (`ATL-0614`) or v0.7.0 analytics.
