/** The numbers of a view as rows, for the table on the page and for the export alike. */
import { csvRow } from "../../scenarios/engine/io";
import { summarizeAccess, type Budget } from "./access";
import type { EmissionRegister } from "../../../domain/contracts";
import type { Experiment, PairedTrip, Place, ReachData } from "./dataset";
import { summarizeFootprint, type Ledger } from "./footprint";
import { inCohort, select, summarizeTravelers, type Cohort } from "./travelers";

export type ImpactView = "reach" | "travelers" | "footprint";
export type Filters = Pick<Cohort, "mode" | "period">;

export type MetricRow = {
  readonly metric: string;
  readonly unit: string;
  readonly originId: string;
  readonly origin: string;
  /** Left out where a number is unavailable. */
  readonly before?: number | undefined;
  readonly after?: number | undefined;
  readonly change?: number | undefined;
  /** How much of what could count does count. */
  readonly numerator: number;
  readonly denominator: number;
  readonly note: string;
};

const ALL = { originId: "all", origin: "All origins" };

export function reachRows(reach: ReachData, budget: Budget): MetricRow[] {
  return reach.origins.flatMap((origin, index) => {
    const summary = summarizeAccess(reach, index, budget);
    const place = { originId: origin.id, origin: origin.name };
    const share = { numerator: summary.comparable, denominator: summary.eligible };
    const counted = (value: number) => (summary.comparable > 0 ? value : undefined);
    // Without anything to compare, a zero would claim that nothing is lost.
    const status = (metric: string, value: number | undefined, note: string): MetricRow => ({
      ...place,
      ...share,
      metric,
      unit: "destinations",
      after: value,
      note,
    });
    return [
      {
        ...place,
        ...share,
        metric: "reachable",
        unit: "destinations",
        before: summary.before,
        after: summary.after,
        change: summary.change,
        note: "Counted among destinations known in both runs",
      },
      status("retained", counted(summary.retained), "Reachable in both runs"),
      status("lost", counted(summary.lost), "Reachable only before"),
      status("gained", counted(summary.gained), "Reachable only after"),
      status("outside", counted(summary.outside), "Out of reach in both runs"),
      status("unknown", summary.unknown, "Not decided in at least one run"),
    ];
  });
}

/** Everything, then every origin with its own part, in one pass over the trips. */
function byOrigin<T>(
  origins: readonly Place[],
  items: readonly T[],
  tripOf: (item: T) => PairedTrip,
): [place: Pick<MetricRow, "originId" | "origin">, items: readonly T[]][] {
  const groups = new Map<string, T[]>(origins.map(({ id }) => [id, []]));
  for (const item of items) groups.get(tripOf(item).originId)?.push(item);
  return [
    [ALL, items],
    ...origins.map(({ id, name }): [Pick<MetricRow, "originId" | "origin">, readonly T[]] => [
      { originId: id, origin: name },
      groups.get(id) ?? [],
    ]),
  ];
}

export function travelerRows(
  origins: readonly Place[],
  trips: readonly PairedTrip[],
  filters: Filters,
): MetricRow[] {
  return byOrigin(origins, select(trips, filters), (trip) => trip).flatMap(([place, group]) => {
    const summary = summarizeTravelers(group);
    const count = (metric: string, value: number, note: string): MetricRow => ({
      ...place,
      metric,
      unit: "sampled trips",
      after: value,
      numerator: value,
      denominator: summary.trips,
      note,
    });
    const delay = (metric: string, value: number | undefined, note: string): MetricRow => ({
      ...place,
      metric,
      unit: "s",
      change: value,
      numerator: summary.completed,
      denominator: summary.trips,
      note,
    });
    return [
      count("completed", summary.completed, "Completed in both runs"),
      count("unchanged", summary.unchanged, "Completed in both runs in the same way"),
      count("lost", summary.lost, "Completed only before"),
      count("gained", summary.gained, "Completed only after"),
      count("incomplete", summary.incomplete, "Completed in neither run"),
      count("removed", summary.removed, "Taken out by the scenario"),
      count("unresolved", summary.unresolved, "The search stopped before an answer"),
      {
        ...place,
        metric: "lost_completion_rate",
        unit: "share",
        after:
          summary.lossRate.denominator > 0
            ? summary.lossRate.numerator / summary.lossRate.denominator
            : undefined,
        ...summary.lossRate,
        note: "Lost over completed before, decided trips only",
      },
      {
        ...place,
        metric: "people_affected",
        unit: "synthetic people",
        after: summary.people,
        ...summary.coverage,
        note: "Different people with a confirmed change. Do not add up over origins",
      },
      delay("arrival_delay_median", summary.delay?.median, "Nearest rank, completed pairs"),
      delay("arrival_delay_p95", summary.delay?.p95, "Nearest rank, completed pairs"),
      delay("arrival_delay_net", summary.delay?.net, "Sum with sign, completed pairs"),
      delay("arrival_delay_positive", summary.delay?.positive, "Sum of later arrivals only"),
    ];
  });
}

export function footprintRows(
  origins: readonly Place[],
  ledger: Ledger,
  register: EmissionRegister,
  filters: Filters,
): MetricRow[] {
  const chosen = ledger.trips.filter(({ trip }) => inCohort(trip, filters));
  return byOrigin(origins, chosen, ({ trip }) => trip).flatMap(([place, group]) => {
    const summary = summarizeFootprint(group);
    const share = { numerator: summary.quantifiedPairs, denominator: summary.completedPairs };
    const some = summary.quantifiedPairs > 0;
    const gaps = Object.entries(summary.gaps).map(([gap, legs]) => `${gap}: ${legs}`);
    return [
      {
        ...place,
        ...share,
        metric: "footprint",
        unit: "g CO2e",
        before: summary.total?.before,
        after: summary.total?.after,
        change: summary.total?.change,
        note: `${register.boundary.label}. Quantified over completed pairs. Legs without a number: ${gaps.join(", ")}`,
      },
      {
        ...place,
        ...share,
        metric: "distance",
        unit: "m",
        before: some ? summary.metres.before : undefined,
        after: some ? summary.metres.after : undefined,
        change: some ? summary.metres.after - summary.metres.before : undefined,
        note: "Checked paths of the quantified pairs",
      },
    ];
  });
}

const COLUMNS = [
  "experiment_id",
  "kind",
  "view",
  "metric",
  "unit",
  "origin_id",
  "origin",
  "budget_min",
  "mode",
  "period",
  "weighting",
  "status",
  "before",
  "after",
  "change",
  "numerator",
  "denominator",
  "note",
];

/** Aggregates only: no person, no trip, no home. */
export function toCsv(
  experiment: Experiment,
  view: ImpactView,
  rows: readonly MetricRow[],
  budget: Budget,
  filters: Filters,
): string {
  const lines = rows.map((row) => {
    const known = [row.before, row.after, row.change].some((value) => value !== undefined);
    return csvRow([
      experiment.id,
      experiment.kind,
      view,
      row.metric,
      row.unit,
      row.originId,
      row.origin,
      view === "reach" ? budget : null,
      view === "reach" ? null : (filters.mode ?? "all"),
      view === "reach" ? null : (filters.period ?? "all"),
      "sample counts (not weighted)",
      known ? "available" : "unavailable",
      row.before,
      row.after,
      row.change,
      row.numerator,
      row.denominator,
      row.note,
    ]);
  });
  return `${[csvRow(COLUMNS), ...lines].join("\n")}\n`;
}

/** What a view needs may have failed to load. The manifest then leaves it out. */
export type ManifestParts = {
  readonly experiment: Experiment;
  readonly origins: readonly Place[];
  readonly reach: ReachData | null;
  readonly register: EmissionRegister | null;
};

/** Everything needed to get the same numbers again. */
export function toManifest(
  { experiment, origins, reach, register }: ManifestParts,
  view: ImpactView,
  budget: Budget,
  filters: Filters,
  edits: unknown,
): string {
  return `${JSON.stringify(
    {
      manifestVersion: "1.0",
      experiment,
      scenario: edits,
      view,
      filters:
        view === "reach" ? { budgetMinutes: budget } : { mode: "all", period: "all", ...filters },
      weighting: "sample counts (not weighted)",
      rules: {
        comparable: "Destinations known in both runs. The origin itself does not count.",
        threshold: "elapsed seconds <= 60 × budget, not rounded",
        elapsed: "Requested departure to arrival, with the wait for the first train",
        percentile: "Nearest rank: sorted[ceil(share × n) − 1]",
        footprint: "Only completed pairs with every leg known in both runs",
      },
      origins: origins.map(({ id, name }) => ({ id, name })),
      destinations: reach?.destinations.map(({ id }) => id),
      emissions: register ?? undefined,
    },
    null,
    2,
  )}\n`;
}
