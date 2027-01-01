# ADR 1: Static files only

**Status:** accepted for 0.1.0, still valid for 0.2.0. A year of timetable is static data too.

## Decision

The release is a folder of static files. Python runs only when data is rebuilt. By default the page requests nothing from other hosts: fonts, basemap and data are part of the build.

## Why

- The data changes a few times a year, so a server would answer the same questions with the same answers.
- The brief sets a target of CHF 0 per month.
- Without a third-party basemap there is no API key, usage quota or tracking, and the map style is fully ours.

Terrain relief is the exception. It is off by default and loads image tiles from swisstopo when a visitor switches it on. If the service is unreachable, only that layer is marked as failed.

Since 0.8.0 there is a second exception of the same kind: [3D buildings](adr-018-buildings.md), also from swisstopo, off by default and dispensable.

## Consequences

- The host must answer HTTP range requests, because PMTiles archives are read in pieces.
- Anything that needs fresh data, such as delays, will need a new decision.

## Hosting

| Host | Range requests | Limits that matter | Verdict |
|---|---|---|---|
| Vercel, Hobby plan | Yes: `streets.pmtiles` returns HTTP 206 for a range request | 100 GB and 1 million requests per month | Production: [atlas.tharrmeehan.ch](https://atlas.tharrmeehan.ch) |
| GitHub Pages | Yes, also in Firefox after a fix reported in March 2026 | 1 GB per site, soft limit of 100 GB per month, no commercial services | Works as an alternative |
| Cloudflare Pages | Not for plain assets on `pages.dev`, according to projects that worked around it | 25 MiB per file | Needs an extra function, or R2 for the archives |
| Any object store or web server | Usually | Depends on the provider | Works |

Release 0.2.0 transfers about 7.4 MB on a first visit, of which 5.5 MB are timetables. At that rate 100 GB cover roughly 13,000 first visits a month. This is a sizing estimate, not production traffic.

Sources: [Vercel Hobby plan](https://vercel.com/docs/plans/hobby), [GitHub Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits), [Cloudflare Pages limits](https://developers.cloudflare.com/pages/platform/limits), [PMTiles issue 584](https://github.com/protomaps/PMTiles/issues/584), [workaround on Cloudflare Pages](https://github.com/design-practices/maplibre-yaml/pull/233).
