/** Who bears a change. Counts of sampled trips and synthetic people, never weighted. */
import type { Outcome, PairedTrip } from "./dataset";

export const PERIODS = [
  { id: "night", label: "Before 06:00", from: 0, until: 360 },
  { id: "morning", label: "06:00 to 09:00", from: 360, until: 540 },
  { id: "day", label: "09:00 to 16:00", from: 540, until: 960 },
  { id: "evening", label: "16:00 to 19:00", from: 960, until: 1140 },
  { id: "late", label: "After 19:00", from: 1140, until: Infinity },
] as const;
export type PeriodId = (typeof PERIODS)[number]["id"];

/** Trips without a plan in the baseline have no mode. They keep a group of their own. */
export const UNCLASSIFIED = "none";
/** Below this many completed pairs, a median says little. The number is always shown. */
export const SMALL_COHORT = 20;

export type Cohort = {
  readonly originId?: string | undefined;
  readonly mode?: string | undefined;
  readonly period?: PeriodId | undefined;
};

export const periodOf = (minute: number): PeriodId =>
  PERIODS.find(({ until }) => minute < until)!.id;

export const inCohort = (trip: PairedTrip, { originId, mode, period }: Cohort): boolean =>
  (originId === undefined || trip.originId === originId) &&
  (mode === undefined || trip.beforeMode === mode) &&
  (period === undefined || periodOf(trip.plannedMinute) === period);

export const select = (trips: readonly PairedTrip[], cohort: Cohort): PairedTrip[] =>
  trips.filter((trip) => inCohort(trip, cohort));

/** The smallest value that at least this share of the sorted values does not exceed. */
export function nearestRank(sorted: readonly number[], share: number): number | undefined {
  return sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)];
}

export type Ratio = { readonly numerator: number; readonly denominator: number };

export type TravelerSummary = Record<Outcome, number> & {
  readonly trips: number;
  /** Trips completed in each run, whatever became of them in the other one. */
  readonly before: number;
  readonly after: number;
  readonly unchanged: number;
  /** Trips that exist in both runs and were decided, over all that exist in both. */
  readonly coverage: Ratio;
  /** Lost trips over those completed before. */
  readonly lossRate: Ratio;
  /** Different people with at least one confirmed change. Never add this up over groups. */
  readonly people: number;
  /** Of completed pairs, in seconds. Missing without any. */
  readonly delay?: {
    readonly count: number;
    readonly median: number;
    readonly p95: number;
    readonly net: number;
    readonly positive: number;
  };
};

export const delayOf = (trip: PairedTrip): number | undefined =>
  trip.outcome === "completed" ? (trip.afterArrival! - trip.beforeArrival!) / 1000 : undefined;

export function summarizeTravelers(trips: readonly PairedTrip[]): TravelerSummary {
  const count: Record<Outcome, number> = {
    completed: 0,
    lost: 0,
    gained: 0,
    incomplete: 0,
    removed: 0,
    unresolved: 0,
  };
  const people = new Set<string>();
  const delays: number[] = [];
  let unchanged = 0;
  for (const trip of trips) {
    count[trip.outcome]++;
    const delay = delayOf(trip);
    if (delay !== undefined) {
      delays.push(delay);
      if (!trip.changed) unchanged++;
    }
    // A search that stopped confirms nothing, and staying at home is the scenario, not its effect.
    if (trip.changed && trip.outcome !== "unresolved" && trip.outcome !== "removed") {
      people.add(trip.person);
    }
  }
  delays.sort((a, b) => a - b);
  const retained = trips.length - count.removed;
  return {
    ...count,
    trips: trips.length,
    before: trips.filter(({ beforeArrival }) => beforeArrival !== undefined).length,
    after: trips.filter(({ afterArrival }) => afterArrival !== undefined).length,
    unchanged,
    coverage: { numerator: retained - count.unresolved, denominator: retained },
    lossRate: { numerator: count.lost, denominator: count.completed + count.lost },
    people: people.size,
    ...(delays.length > 0
      ? {
          delay: {
            count: delays.length,
            median: nearestRank(delays, 0.5)!,
            p95: nearestRank(delays, 0.95)!,
            net: delays.reduce((sum, delay) => sum + delay, 0),
            positive: delays.reduce((sum, delay) => sum + Math.max(0, delay), 0),
          },
        }
      : {}),
  };
}

export type ModeChange = {
  readonly before: string;
  readonly after: string;
  readonly trips: number;
};

/** From the mode before to the mode after, for trips that were decided and exist in both runs. */
export function modeChanges(trips: readonly PairedTrip[]): ModeChange[] {
  const table = new Map<string, { before: string; after: string; trips: number }>();
  for (const { beforeMode: before, afterMode: after, outcome } of trips) {
    if (outcome === "removed" || outcome === "unresolved") continue;
    const key = `${before}>${after}`;
    const row = table.get(key) ?? { before, after, trips: 0 };
    row.trips++;
    table.set(key, row);
  }
  return [...table.values()].sort(
    (a, b) => a.before.localeCompare(b.before) || a.after.localeCompare(b.after),
  );
}
