# Handoff

State of the work on 0.4.0. Details: [release notes](docs/releases/v0.4.0.md), [work packages](docs/backlog/v0.4.0.md).

**Done:** ATL-0401 to ATL-0413 (names from the brief, not tracker ids). P0 and P1 pass locally.

**Committed together, not pushed.** 0.3.0 and 0.4.0 share one series of commits on `main` after `855c778`: pipeline, data, web, docs. There is no commit that holds 0.3.0 alone.

**Blockers:** none.

## Check the state

```sh
pnpm install --frozen-lockfile
pnpm data:verify
pnpm lint && pnpm test && pnpm build && pnpm e2e
cd pipelines/geo && pixi run lint && pixi run typecheck && pixi run test
```

Rebuild with `pnpm data:build`. It needs `data/raw`, which is filled on the first run and is not in Git.

## Next

1. Push, and let the hosted CI run once.
2. The owner wants as many cars and people as possible, up to millions, as realistic as the data allows. This answers [what weight a car carries](docs/releases/v0.4.0.md#next-decision): one car is one car.
3. 0.5.0 starts at `pipelines/geo/src/atlas_geo/roads/legs.py`: the form of a proposal that connections by public transport should share.
