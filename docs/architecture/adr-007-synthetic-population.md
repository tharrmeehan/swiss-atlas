# ADR 7: How the population is made

**Status:** accepted for 0.3.0. Figures, fit and limits are in the [model card](../model-card/population-v0.3.0.md).

## Whole country, commune level

All needed statistics exist for every commune, under terms that allow publishing. A single canton would have cut off its commuters. The [roadmap](../roadmap.md) of 0.2.0 proposed one canton; that is no longer needed.

Communes are those of 1 January 2026, the same as on the map. The official list maps former numbers in the older tables to a single current commune. Counts are added for mergers and carried over for renumberings. A split would stop the build.

## A weighted sample

One fictional household stands for about 50 real ones. Each commune and household size gets its own weight. Rounding it to thousandths leaves at most 0.9 of a person difference per commune. The 191,334 residents and their trips fit in 2.00 MB. Halving the sampling rate raised the work destination distribution gap from 14.79% to 21.22%.

A sample is honest about its precision: a small commune has a handful of records, and the app says how many. Members of a household share one weight. Weights are whole thousandths, so sums are exact and do not depend on the order of adding.

## Steps

1. **Households** per commune and size, from the register.
2. **Ages** by iterative proportional fitting. Start: the national table of age and household size. Margins: the age classes and household sizes of the commune.
3. **Roles**, such as pupil, commuter or not working, from the structural survey by canton and age.
4. **Places of work** from the commuter matrix.
5. **A day** of trips, see [ADR 8](adr-008-activity-day.md).

The published table of age, size *and* commune is not used as input. It is kept for comparison, so there is something to test the result with.

## Hidden cells stay hidden

The publisher replaces counts from 1 to 3 in small cells. The model puts 2 in their place. It does not work out the real number from totals, although that would sometimes be possible.

The commuter matrix hides small routes in the same way. Those people work in "an unnamed commune in canton X" in the app too. Spreading them over plausible communes would invent precision.

## Same input, same people

Every random draw depends on the seed, step and record, not a running generator. Building fewer cantons preserves household membership and age classes but changes the available destinations and can change the day. `buildId` hashes inputs, assumptions, profile, seed and model version. A link to a resident selects nobody if the build ID changes.

## Alternatives

- **Microdata or an existing transport scenario:** neither is needed to rebuild a small sample from public aggregates. We did not seek individual records or rely on a separate scenario licence.
- **Fitting to the full joint table:** about one in eight of its cells is hidden, and nothing would be left to compare with.
