/** Compares what two runs reach within a time budget. Thresholds are exact: 1800 s is 30 minutes. */
import type { ReachData, ReachTable } from "./dataset";
import { NEVER } from "./reach";

export const BUDGETS = [15, 30, 45, 60] as const;
export type Budget = (typeof BUDGETS)[number];

export type Verdict = "in" | "out" | "unknown";
export type Change = "retained" | "lost" | "gained" | "outside" | "unknown";

/** An arrival that was found proves reachability, also when the search stopped later on. */
export function verdict(table: ReachTable, cell: number, budget: Budget): Verdict {
  const limit = budget * 60;
  const seconds = table.seconds[cell]!;
  if (seconds !== NEVER && seconds <= limit) return "in";
  return table.proven[cell]! >= limit ? "out" : "unknown";
}

export function changeOf(reach: ReachData, cell: number, budget: Budget): Change {
  const before = verdict(reach.before, cell, budget);
  const after = verdict(reach.after, cell, budget);
  if (before === "unknown" || after === "unknown") return "unknown";
  if (before === "in") return after === "in" ? "retained" : "lost";
  return after === "in" ? "gained" : "outside";
}

export const cellOf = (reach: ReachData, origin: number, destination: number): number =>
  origin * reach.destinations.length + destination;

export type AccessSummary = Record<Change, number> & {
  /** Destinations of the inventory except the origin itself. */
  readonly eligible: number;
  /** Those known in both runs. All counts below refer to them. */
  readonly comparable: number;
  /** Missing when nothing is comparable. That is not zero. */
  readonly before?: number;
  readonly after?: number;
  readonly change?: number;
};

export function summarizeAccess(reach: ReachData, origin: number, budget: Budget): AccessSummary {
  const count: Record<Change, number> = {
    retained: 0,
    lost: 0,
    gained: 0,
    outside: 0,
    unknown: 0,
  };
  let eligible = 0;
  reach.destinations.forEach(({ id }, destination) => {
    if (id === reach.origins[origin]!.id) return;
    eligible++;
    count[changeOf(reach, cellOf(reach, origin, destination), budget)]++;
  });
  const comparable = eligible - count.unknown;
  if (comparable === 0) return { ...count, eligible, comparable };
  return {
    ...count,
    eligible,
    comparable,
    before: count.retained + count.lost,
    after: count.retained + count.gained,
    change: count.gained - count.lost,
  };
}
