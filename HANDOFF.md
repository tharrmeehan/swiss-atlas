# Handoff · v0.6.0 Scenario Lab (Checkpoint 1 complete)

**Milestone:** v0.6.0 · Scenario Lab (`ATL-0600`) — **Checkpoint 1 (WP 01–04) complete, awaiting user review before starting WP 05.**

**Git state:** v0.5.0 is committed on `main` (`0589573`–`b08b622`, local, not pushed). v0.6.0 Checkpoint 1 changes are in the working tree.

## Data versions & pilot baseline

- **Timetable:** `transit.json` feed `20261219` (`2026-12-13` to `2027-12-11`), `transit-rail.bin`
- **Synthetic population:** `population.bin` build `cb9317ac` (model `2.0`, seed `20241231`)
- **Pilot corridor:** `baden-maegenwil-zurich-rail-v1` (Baden, Mägenwil, Wettingen, Brugg, Lenzburg, Aarau, Zürich + corridor interchange hubs Mellingen Heitersberg, Killwangen-Spreitenbach, Dietikon, Othmarsingen, Schlieren) on Wednesday `2027-01-13` (service day `31`)
- **Baseline ID:** `20261219:cb9317ac:baden-maegenwil-zurich-rail-v1` (`1,522` sampled pilot trips across `390+` scheduled rail departures; works completely from committed static files, even without `full/`)

## Completed work packages (Checkpoint 1)

| Key | Work package | Status & evidence |
|---|---|---|
| `ATL-0601` | Inspect v0.5 pilot and alternative coverage | Done. Audited v0.5.0 shipped capabilities vs missing pieces in [docs/backlog/v0.6.0.md](docs/backlog/v0.6.0.md); verified real pilot departures and commuters on `2027-01-13` |
| `ATL-0602` | Freeze baseline and define scenario schema | Done. [schema.ts](apps/web/src/features/scenarios/engine/schema.ts), [pilot.ts](apps/web/src/features/scenarios/engine/pilot.ts), [ADR 16](docs/architecture/adr-016-scenario-lab.md), [engine.test.ts](apps/web/tests/scenarios/engine.test.ts) (schema validation, canonical digest, no-op invariance) |
| `ATL-0603` | Cancel one service instance end to end | Done. [transit.ts](apps/web/src/features/scenarios/engine/transit.ts) (direct + 1-transfer search with `NO_BOARDING`/`NO_ALIGHTING`, `240 s` min transfer, explicit horizon & rejection reason codes), [replan.ts](apps/web/src/features/scenarios/engine/replan.ts), [published.test.ts](apps/web/tests/scenarios/published.test.ts) |
| `ATL-0604` | Compare one rider in the existing map | Done. [comparison.ts](apps/web/src/features/scenarios/rendering/comparison.ts), [ScenarioPanel.tsx](apps/web/src/features/scenarios/ui/ScenarioPanel.tsx), [RiderDetails.tsx](apps/web/src/features/scenarios/ui/RiderDetails.tsx), [useScenarios.ts](apps/web/src/app/useScenarios.ts), ghost route layer in [style.ts](apps/web/src/features/map/style.ts), non-mutating cancel filter in [playback.ts](apps/web/src/features/mobility/playback.ts), [scenarios.spec.ts](apps/web/e2e/scenarios.spec.ts) |

### Verified real pilot walkthrough (Wednesday `2027-01-13`)

- **Suggested departure:** `S19 #19925 → Pfäffikon ZH` (SBB, departs `06:53` from Baden), `15` assigned synthetic riders (`~763` weighted).
- **Cancel & recompute:** `167 ms` across `1,522` pilot trips; `15` directly exposed, `15` replanned (`+105` rider-min, mean `+7 min` among replanned), `0` scenario boardings on canceled `S19 #19925`.
- **Example rider (`Synth-5733573`, Wettingen → Mägenwil):**
  - Baseline: `S19` `06:56 Wettingen (Pl. 4) → 07:03 Dietikon (Pl. 4)` → `S11` `07:15 Dietikon (Pl. 3) → 07:27 Mägenwil (Pl. 1)` (arrives `07:32`).
  - Scenario: `S19` `07:26 Wettingen (Pl. 4) → 07:33 Dietikon (Pl. 4)` → `S11` `07:45 Dietikon (Pl. 3) → 07:57 Mägenwil (Pl. 1)` (arrives `08:02`, **+30 min**).
  - Rejected alternatives listed with `[canceled]` and `[after_cutoff]` reasons.

## Launch & verification commands

```sh
pnpm dev                 # interactive dev server (open Scenarios tab on 2027-01-13)
pnpm lint && pnpm test && pnpm build && pnpm e2e
```

## Verification evidence (Checkpoint 1)

- `pnpm lint`: ESLint + Prettier clean
- `pnpm build`: TypeScript + Vite production build clean
- `pnpm test`: **347/347** passed (27 test files, including `tests/scenarios/engine.test.ts` and `tests/scenarios/published.test.ts`)
- `pnpm e2e`: **99/100** passed in a 4-worker SwiftShader run (`e2e/mobility.spec.ts:93` hit the 45 s timeout under 4-worker SwiftShader contention); re-running `e2e/mobility.spec.ts`, `e2e/mobile.spec.ts`, and `e2e/scenarios.spec.ts` at `--workers=2` (matching CI) passed **25/25** (`mobility.spec.ts:93` in 23.4 s; all 3 new `e2e/scenarios.spec.ts` desktop & light/dark axe accessibility checks in 3.6–5.1 s)

## Next action (pending user approval)

Start **Checkpoint 2 (WP 05–08)**:
- WP 05 (`ATL-0605`): Delay one service & transfer recomputation + Fixture A (`+5 min → +20 min` arrival shift, equality & cutoff tests)
- WP 06 (`ATL-0606`): Timed directed road closures `[start, end)` + Fixture C (detour + reverse-edge preservation)
- WP 07 (`ATL-0607`): Household car resource reconciliation & transactional rollback + Fixture D
- WP 08 (`ATL-0608`): Paired ledgers, transition metrics & full Fixture B coverage tests
