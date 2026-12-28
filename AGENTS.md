# Swiss Atlas

Static map application (`apps/web`) fed by a build-time geodata pipeline (`pipelines/geo`). Nothing runs on a server.

## Commands

| Task | Command |
|---|---|
| Install web dependencies | `pnpm install` |
| Run the app | `pnpm dev` |
| Web gates | `pnpm lint && pnpm test && pnpm build && pnpm e2e` |
| Pipeline gates (in `pipelines/geo`) | `pixi run lint && pixi run typecheck && pixi run test` |
| Rebuild national data | `pnpm data:build` |

`pnpm e2e` tests the last `pnpm build`.

## Rules

- `apps/web/public/data` is generated. Change the pipeline and rebuild; never edit the files.
- `contracts.py` and `contracts.ts` describe the same files. Change both together.
- Unknown values are omitted, never set to zero or guessed. The inspector says "Not published".
- Everything shown names its source. Wikidata names are aliases, never the displayed name. Mark values this project calculates as derived.
- Do metric work in LV95 (EPSG:2056). WGS84 appears only in exports.
- A new source needs an entry in `data/manifests/sources.json` with verified terms that allow redistribution.
- Map colours live in `features/map/palette.ts`, interface tokens in `styles/tokens.css`.
- The map style is a pure function of state (`features/map/style.ts`). Do not call `addLayer` or `setFilter` elsewhere.
- The rail layer is geometry, not a validated routing graph. Do not describe it as one.
