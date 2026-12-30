# Handoff

State of the work on 0.5.0: every private car of the country, one to one. Decisions: [ADR 15](docs/architecture/adr-015-every-car.md). Guide: [roads](docs/architecture/roads.md). Release notes: [v0.5.0](docs/releases/v0.5.0.md).

**0.4.0 and earlier are committed on `main`, not pushed.** Everything for 0.5.0 is built, verified, measured and documented locally in the working tree, ready for review and commit.

**Done:**

- National build (`pnpm data:build`, 1 h 40 m 29 s): 100/100 checks passed in `data/reports/build.json`; `apps/web/public/data/full/` generated (307 MB, outside Git); `pnpm data:verify` confirms 20 catalog artifacts match.
- Jams & fit reviewed: waiting dropped from 31% to 11.4% of driving time (332,738 h / 2,923,684 h; 8.75% of drives lose ≥1 min; p95 4 min 46 s). All survey fit groups pass the 5% gate (errands −3.63%). Top 20 bottlenecks verified against OpenStreetMap lane/signal tags (no parsing bugs; 6 urban chokepoints hit the 100-min cap). ASTRA comparison: 69.9% total ratio, 0.838 correlation across 205 stations.
- All gates passing:
  - Web: `pnpm lint`, `pnpm test` (339/339), `pnpm build`, `pnpm e2e` (97/97, no retries)
  - Pipeline: `pixi run lint`, `pixi run typecheck`, `pixi run test` (350/350), `pnpm data:verify`
- Measurements (`pnpm --filter @swiss-atlas/web measure`), screenshots (`docs/images/cars-*.webp`), release notes (`docs/releases/v0.5.0.md`), `README.md`, `CHANGELOG.md`, model card (`docs/model-card/population-v0.3.0.md`), `docs/data-sources.md` and version bumps (`0.5.0`) updated.

## Next

1. Review `git status` / `git diff`, commit 0.5.0, and push `main` when ready.
2. Next milestone: [0.6.0 — Journeys on scheduled services](docs/roadmap.md#060-journeys-on-scheduled-services).
