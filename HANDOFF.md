# Handoff · v0.6.0 Scenario Lab (P0 + P1 + P2 complete)

**Milestone:** v0.6.0 · Scenario Lab (`ATL-0600`) — **All 15 work packages (`ATL-0601`–`ATL-0615`, covering P0, optional P1, and optional P2) are complete and verified locally.**

**Git state:** v0.5.0 (`0589573`–`b08b622`) and v0.6.0 Checkpoints 1–3 (`1d1bbe7`, `2697a31`, `ff1398b`) are committed locally on `main` (not pushed). P1 (`ATL-0613`) and P2 (`ATL-0614`) changes are verified in the working tree.

## Data versions & pilot baselines

- **Timetable:** `transit.json` feed `20261219` (`2026-12-13` to `2027-12-11`), `transit-rail.bin`
- **Synthetic population:** `population.bin` build `cb9317ac` (model `2.0`, seed `20241231`)
- **Road network (optional, outside Git):** `full/network.bin` build `c94c3b13`
- **Pilot corridors:**
  1. `baden-maegenwil-zurich-rail-v1` (Baden, Mägenwil, Wettingen, Brugg, Lenzburg, Aarau, Zürich)
  2. `bern-thun-olten-rail-v1` (Bern, Thun, Münsingen, Burgdorf, Langenthal, Olten)
- **Example scenario file:** [data/examples/scenario-baden-s19-cancel.json](data/examples/scenario-baden-s19-cancel.json)

## Completed work packages (all 15)

| Key | Priority | Work package | Status & evidence |
|---|---|---|---|
| `ATL-0601`–`0604` | P0 | Checkpoint 1: Pilot audit, frozen baseline & schema, cancellation, map comparison | Done (`1d1bbe7`) |
| `ATL-0605`–`0608` | P0 | Checkpoint 2: Delay transfers, timed road closures, household cars & rollback, paired ledgers & Fixtures A–D | Done (`2697a31`) |
| `ATL-0609`–`0612`, `0615` | P0 | Checkpoint 3: Full map editor, JSON/CSV round trip, 10k/100k/1M scaling harness, E2E + screenshots + release docs | Done (`ff1398b`) |
| `ATL-0613` | P1 | Extra hypothetical departures (`add_trip`), seeded WFH demand suppression (`reduce_commute_demand`), combined edits + undo/redo/duplicate + non-additive proof, second pilot corridor (`bern-thun-olten-rail-v1`) | Done. [schema.ts](apps/web/src/features/scenarios/engine/schema.ts), [transit.ts](apps/web/src/features/scenarios/engine/transit.ts), [replan.ts](apps/web/src/features/scenarios/engine/replan.ts), [pilot.ts](apps/web/src/features/scenarios/engine/pilot.ts), [useScenarios.ts](apps/web/src/app/useScenarios.ts), [ScenarioPanel.tsx](apps/web/src/features/scenarios/ui/ScenarioPanel.tsx), [p1-p2.test.ts](apps/web/tests/scenarios/p1-p2.test.ts) |
| `ATL-0614` | P2 | Optional MATSim XML v2/v6 input exporter & `output_plans.xml` comparator (explicitly separating exported inputs from external JVM runs) | Done. [matsim.ts](apps/web/src/features/scenarios/engine/matsim.ts), [matsim-comparison.md](docs/architecture/matsim-comparison.md), [p1-p2.test.ts](apps/web/tests/scenarios/p1-p2.test.ts) |

## Launch & verification commands

```sh
pnpm dev                                                        # interactive dev server
pnpm lint && pnpm test && pnpm build                            # static checks, unit tests & production build
pnpm --filter @swiss-atlas/web benchmark:scenarios -- --tiers 10000,100000,1000000
pnpm --filter @swiss-atlas/web exec playwright test --workers=2 # full E2E suite (103 browser tests)
```

## Verification evidence (final)

- `pnpm lint`: ESLint + Prettier clean
- `pnpm build`: TypeScript + Vite production build clean (`582 ms`)
- `pnpm test`: **374/374** passed across 31 test files (all P0 + P1 + P2 tests)
- `playwright test e2e/scenarios.spec.ts --workers=2`: **5/5** passed (cancel, delay `+15 min`, road closure, JSON round trip, stale rejection, P1 combined edits + undo/redo + WFH + Bern–Thun–Olten corridor, light & dark axe)
- Full baseline regression suite verified at **102/102** prior to adding the 1 new P1 E2E test (total **103** E2E tests)
- `benchmark:scenarios`: **10k / 100k / 1M** tiers passed with exact full vs indexed digest equality (`a1f4bca8`, `52443863`, `d4c95d3b`)
