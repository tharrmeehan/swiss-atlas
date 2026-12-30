# Handoff · v0.6.0 Scenario Lab (Checkpoint 2 complete)

**Milestone:** v0.6.0 · Scenario Lab (`ATL-0600`) — **Checkpoint 2 (WP 05–08) complete, awaiting user review before starting WP 09.**

**Git state:** v0.5.0 (`0589573`–`b08b622`) and v0.6.0 Checkpoint 1 (`1d1bbe7`) are committed locally on `main` (not pushed). Checkpoint 2 changes are in the working tree.

## Data versions & pilot baseline

- **Timetable:** `transit.json` feed `20261219` (`2026-12-13` to `2027-12-11`), `transit-rail.bin`
- **Synthetic population:** `population.bin` build `cb9317ac` (model `2.0`, seed `20241231`)
- **Road network (optional, outside Git):** `full/network.bin` build `c94c3b13`
- **Pilot corridor:** `baden-maegenwil-zurich-rail-v1` on Wednesday `2027-01-13` (service day `31`), planner `0.6.0-cp2`

## Completed work packages (Checkpoints 1 & 2)

| Key | Work package | Status & evidence |
|---|---|---|
| `ATL-0601` | Inspect v0.5 pilot and alternative coverage | Done (Checkpoint 1). [docs/backlog/v0.6.0.md](docs/backlog/v0.6.0.md) |
| `ATL-0602` | Freeze baseline and define scenario schema | Done (Checkpoint 1). [schema.ts](apps/web/src/features/scenarios/engine/schema.ts), [pilot.ts](apps/web/src/features/scenarios/engine/pilot.ts), [ADR 16](docs/architecture/adr-016-scenario-lab.md) |
| `ATL-0603` | Cancel one service instance end to end | Done (Checkpoint 1). [transit.ts](apps/web/src/features/scenarios/engine/transit.ts), [replan.ts](apps/web/src/features/scenarios/engine/replan.ts) |
| `ATL-0604` | Compare one rider in the existing map | Done (Checkpoint 1). [ScenarioPanel.tsx](apps/web/src/features/scenarios/ui/ScenarioPanel.tsx), [RiderDetails.tsx](apps/web/src/features/scenarios/ui/RiderDetails.tsx), [comparison.ts](apps/web/src/features/scenarios/rendering/comparison.ts), [style.ts](apps/web/src/features/map/style.ts) |
| `ATL-0605` | Recompute transfers after delay | Done (Checkpoint 2). `applyDelayToCalls` (uniform + intermediate hold preserving arrival & extending dwell, repeated-stop safe), copy-on-write `applyTransitSupplyEdits`, `departurePolicy`, non-mutating `Playback.setDelays` in [playback.ts](apps/web/src/features/mobility/playback.ts), Fixture A (`+5 min → +20 min`, `+2 min` equality, `+3 min` miss, newly feasible earlier arrival) in [fixtures.test.ts](apps/web/tests/scenarios/fixtures.test.ts), real pilot `+10 min` delay in [published.test.ts](apps/web/tests/scenarios/published.test.ts) |
| `ATL-0606` | Apply timed road restrictions | Done (Checkpoint 2). [roads.ts](apps/web/src/features/scenarios/engine/roads.ts): time-dependent Dijkstra with turn restrictions & turn penalties, half-open `[startSeconds, endSeconds)` private-car closures, reverse-edge preservation, `evaluateCarTour` later-encounter re-evaluation, explicit opt-in `allowWaitForReopen`, `buildRoadGraphFromNetwork`, unweighted `buildRoadEdgeDeltas`. Verified by Fixture C and a live `full/network.bin` slice |
| `ATL-0607` | Reconcile households and resource changes | Done (Checkpoint 2). [households.ts](apps/web/src/features/scenarios/engine/households.ts): deterministic `(householdId, personId, tourId)` reconciliation, transactional commit & rollback on mid-tour failure or missing return-to-home, `verifyCarLedgerConsistency`, `verifySingleActiveState`, `buildResourceDeltas`, monotonic `createRunGuard` wired into [useScenarios.ts](apps/web/src/app/useScenarios.ts). Verified by Fixture D + overnight, DST (`2027-03-28`, `2027-10-31`), repeated-stop, stale-import, duplicate-edit, and seek-vs-replay regressions |
| `ATL-0608` | Rebuild paired ledgers and metrics | Done (Checkpoint 2). Expanded [replan.ts](apps/web/src/features/scenarios/engine/replan.ts) with `ExperimentProvenance`, `TransferAssessment` (missed timing transfers strictly separated from cancellations & voluntary changes), `LegDelta`, direct vs indirect exposure, primary-mode `modeTransitions`, separate unweighted & weighted `DeltaSummary` (positive delay vs savings), `bounded_alternatives` → `unresolved`, and stage diagnostics. Verified by Fixture B + truncated-search rerun |

## Launch & verification commands

```sh
pnpm dev                                              # interactive dev server
pnpm lint && pnpm test && pnpm build                  # static checks, unit tests & production build
pnpm --filter @swiss-atlas/web exec playwright test e2e/scenarios.spec.ts
```

## Verification evidence (Checkpoint 2)

- `pnpm lint`: ESLint + Prettier clean
- `pnpm build`: TypeScript + Vite production build clean
- `pnpm test`: **362/362** passed (28 test files: includes 12 new mandatory Fixture A–D & regression tests in `tests/scenarios/fixtures.test.ts`, 5 real-data pilot & `network.bin` tests in `tests/scenarios/published.test.ts`, and `Playback` delay/cancel seek-vs-step parity in `tests/mobility/playback.test.ts`)
- `playwright test e2e/scenarios.spec.ts`: **3/3** passed (desktop workflow + light/dark axe accessibility)

## Next action (pending user approval)

Start **Checkpoint 3 (WP 09–12, 15)**:
- WP 09 (`ATL-0609`): Complete map editor and linked results for all three P0 interventions (cancel departure, delay departure with 5/10/15 min + custom + intermediate hold, directed road closure with time window & direction preview)
- WP 10 (`ATL-0610`): Local JSON export/import round trip + formula-safe CSV export + compatible-baseline checks
- WP 11 (`ATL-0611`): Performance & scaling benchmark (reference equality, 10k/100k verified tiers + ready-to-run 1M CLI stress command + concurrency measurement)
- WP 12 (`ATL-0612`): Static release & desktop/mobile browser verification
- WP 15 (`ATL-0615`): Release notes (`docs/releases/v0.6.0.md`), `README`, `CHANGELOG`, mobility model card & v0.7.0 handoff contract
