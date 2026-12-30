/**
 * Pure scenario evaluation, deterministic replanning and paired comparison metrics.
 *
 * Never mutates the baseline or timetable. Guarantees no-op invariance (empty interventions produce
 * zero changed outcomes and zero deltas).
 */
import type { PilotBaseline, PilotDemand } from "./pilot";
import { validateScenario, type ScenarioDefinition, type ValidationIssue } from "./schema";
import {
  DEFAULT_EARLIEST_OFFSET_S,
  DEFAULT_LATEST_OFFSET_S,
  DEFAULT_MIN_TRANSFER_S,
  DEFAULT_WALK_ACCESS_S,
  DEFAULT_WALK_EGRESS_S,
  formatHHMM,
  searchConnections,
  type RejectedCandidate,
  type SolverCoverage,
  type TransitItinerary,
} from "./transit";

export type OutcomePartition =
  | "completed_both"
  | "lost_completion"
  | "gained_completion"
  | "incomplete_both"
  | "removed_demand"
  | "unresolved";

export type DivergencePoint = {
  readonly timeMs: number;
  readonly stopNumber: number;
  readonly stopName: string;
  readonly reason: string;
};

export type PairedOutcome = {
  readonly demand: PilotDemand;
  readonly partition: OutcomePartition;
  readonly directlyExposed: boolean;
  readonly changed: boolean;
  readonly baseline: TransitItinerary | null;
  readonly scenario: TransitItinerary | null;
  /** Scenario minus baseline, strictly null unless partition === "completed_both". */
  readonly arrivalDeltaSeconds: number | null;
  readonly elapsedDeltaSeconds: number | null;
  readonly waitDeltaSeconds: number | null;
  readonly firstDivergence: DivergencePoint | null;
  readonly explanation: string;
  readonly rejectedCandidates: readonly RejectedCandidate[];
  readonly coverage: SolverCoverage;
};

export type ServiceBoardingDelta = {
  readonly tripInstanceId: string;
  readonly trip: number;
  readonly day: number;
  readonly routeName: string;
  readonly category: string;
  readonly headsign: string;
  readonly trainNumber: number | null;
  readonly canceled: boolean;
  readonly baselineBoardings: number;
  readonly scenarioBoardings: number;
  readonly deltaBoardings: number;
  readonly baselineWeighted: number;
  readonly scenarioWeighted: number;
};

export type DeltaSummary = {
  readonly count: number;
  readonly meanSeconds: number | null;
  readonly medianSeconds: number | null;
  readonly p95Seconds: number | null;
  readonly totalPersonMinutes: number;
  readonly delayedCount: number;
  readonly savedCount: number;
};

export type ScenarioMetrics = {
  readonly totalDemands: number;
  readonly directlyExposedDemands: number;
  readonly directlyExposedPeople: number;
  readonly changedDemands: number;
  readonly changedPeople: number;
  readonly completedBoth: number;
  readonly completedUnchanged: number;
  readonly completedChanged: number;
  readonly lostCompletion: number;
  readonly gainedCompletion: number;
  readonly incompleteBoth: number;
  readonly removedDemand: number;
  readonly unresolved: number;
  readonly arrivalDelta: DeltaSummary;
  readonly elapsedDelta: DeltaSummary;
  readonly waitDelta: DeltaSummary;
  readonly totalBaselineBoardings: number;
  readonly totalScenarioBoardings: number;
};

export type ScenarioResult = {
  readonly ok: true;
  readonly canonicalKey: string;
  readonly scenario: ScenarioDefinition;
  readonly baselineId: string;
  readonly serviceDate: string;
  readonly solverCoverage: SolverCoverage;
  readonly canceledTripInstanceIds: ReadonlySet<string>;
  readonly outcomes: readonly PairedOutcome[];
  readonly affectedOutcomes: readonly PairedOutcome[];
  readonly metrics: ScenarioMetrics;
  readonly serviceDeltas: readonly ServiceBoardingDelta[];
  readonly computeMs: number;
};

export type ScenarioRunOutcome =
  ScenarioResult | { readonly ok: false; readonly issues: readonly ValidationIssue[] };

/** Evaluates a scenario definition against an immutable frozen baseline. */
export function runScenario(
  baseline: PilotBaseline,
  scenario: ScenarioDefinition,
): ScenarioRunOutcome {
  const started = performance.now();
  const validated = validateScenario(scenario, baseline.context);
  if (!validated.ok) return validated;

  const canceled = new Set<string>();
  for (const edit of validated.scenario.interventions) {
    if (edit.kind === "cancel_trip") canceled.add(edit.tripInstanceId);
  }

  const outcomes: PairedOutcome[] = [];
  const affectedOutcomes: PairedOutcome[] = [];
  const exposedPeople = new Set<number>();
  const changedPeople = new Set<number>();

  const baselineBoardings = new Map<string, { count: number; weighted: number }>();
  const scenarioBoardings = new Map<string, { count: number; weighted: number }>();

  let directlyExposedDemands = 0;
  let changedDemands = 0;
  let completedBoth = 0;
  let completedUnchanged = 0;
  let completedChanged = 0;
  let lostCompletion = 0;
  let gainedCompletion = 0;
  let incompleteBoth = 0;
  const removedDemand = 0;
  let unresolved = 0;

  const arrivalDeltas: number[] = [];
  const elapsedDeltas: number[] = [];
  const waitDeltas: number[] = [];
  let totalBaselineBoardings = 0;
  let totalScenarioBoardings = 0;

  for (const base of baseline.assignments) {
    const { demand, itinerary: basePlan } = base;
    if (basePlan) {
      for (const leg of basePlan.legs) {
        totalBaselineBoardings += 1;
        addCount(baselineBoardings, leg.tripInstanceId, demand.weight);
      }
    }

    const exposed =
      basePlan !== null && basePlan.legs.some((leg) => canceled.has(leg.tripInstanceId));
    if (exposed) {
      directlyExposedDemands += 1;
      exposedPeople.add(demand.person);
    }

    // Recompute deterministically for every demand (no-op gives identical best plan).
    const search =
      canceled.size === 0
        ? {
            best: basePlan,
            rejected: base.rejected,
            coverage: base.coverage,
          }
        : searchConnections(
            baseline.index,
            {
              originStop: demand.originStop,
              destinationStop: demand.destinationStop,
              plannedDepartureMs: demand.plannedDepartureMs,
              earliestDepartureMs: demand.plannedDepartureMs + DEFAULT_EARLIEST_OFFSET_S * 1000,
              latestDepartureMs: demand.plannedDepartureMs + DEFAULT_LATEST_OFFSET_S * 1000,
              latestArrivalMs: demand.latestArrivalMs,
              minTransferSeconds: DEFAULT_MIN_TRANSFER_S,
              walkAccessSeconds: DEFAULT_WALK_ACCESS_S,
              walkEgressSeconds: DEFAULT_WALK_EGRESS_S,
            },
            canceled,
          );

    const nextPlan = search.best;
    if (nextPlan) {
      for (const leg of nextPlan.legs) {
        totalScenarioBoardings += 1;
        addCount(scenarioBoardings, leg.tripInstanceId, demand.weight);
      }
    }

    let partition: OutcomePartition;
    if (basePlan && nextPlan) {
      partition = "completed_both";
      completedBoth += 1;
    } else if (basePlan && !nextPlan) {
      // Distinguish confirmed loss (hard cutoff / exhaustive window) vs bounded search.
      partition = search.coverage === "bounded_alternatives" ? "unresolved" : "lost_completion";
      if (partition === "lost_completion") lostCompletion += 1;
      else unresolved += 1;
    } else if (!basePlan && nextPlan) {
      partition = "gained_completion";
      gainedCompletion += 1;
    } else {
      partition = "incomplete_both";
      incompleteBoth += 1;
    }

    const changed = !sameItinerary(basePlan, nextPlan);
    if (partition === "completed_both") {
      if (changed) completedChanged += 1;
      else completedUnchanged += 1;
    }
    if (changed) {
      changedDemands += 1;
      changedPeople.add(demand.person);
    }

    const arrivalDeltaSeconds =
      basePlan && nextPlan ? Math.round((nextPlan.arrivalMs - basePlan.arrivalMs) / 1000) : null;
    const elapsedDeltaSeconds =
      basePlan && nextPlan ? nextPlan.elapsedSeconds - basePlan.elapsedSeconds : null;
    const waitDeltaSeconds =
      basePlan && nextPlan ? nextPlan.waitSeconds - basePlan.waitSeconds : null;

    if (arrivalDeltaSeconds !== null) arrivalDeltas.push(arrivalDeltaSeconds);
    if (elapsedDeltaSeconds !== null) elapsedDeltas.push(elapsedDeltaSeconds);
    if (waitDeltaSeconds !== null) waitDeltas.push(waitDeltaSeconds);

    const firstDivergence = findDivergence(basePlan, nextPlan, canceled);
    const explanation = explainOutcome(demand, basePlan, nextPlan, canceled, partition);

    const paired: PairedOutcome = {
      demand,
      partition,
      directlyExposed: exposed,
      changed,
      baseline: basePlan,
      scenario: nextPlan,
      arrivalDeltaSeconds,
      elapsedDeltaSeconds,
      waitDeltaSeconds,
      firstDivergence,
      explanation,
      rejectedCandidates: search.rejected,
      coverage: search.coverage,
    };
    outcomes.push(paired);
    if (exposed || changed) affectedOutcomes.push(paired);
  }

  // Sort affected riders: lost first, then largest arrival shift, then person id.
  affectedOutcomes.sort((a, b) => {
    const rank = (o: PairedOutcome) =>
      o.partition === "lost_completion" || o.partition === "unresolved" ? 0 : 1;
    return (
      rank(a) - rank(b) ||
      Math.abs(b.arrivalDeltaSeconds ?? 0) - Math.abs(a.arrivalDeltaSeconds ?? 0) ||
      a.demand.person - b.demand.person ||
      a.demand.tripIndex - b.demand.tripIndex
    );
  });

  const touchedTrips = new Set<string>([
    ...canceled,
    ...baselineBoardings.keys(),
    ...scenarioBoardings.keys(),
  ]);
  const serviceDeltas: ServiceBoardingDelta[] = [];
  for (const id of touchedTrips) {
    const b = baselineBoardings.get(id) ?? { count: 0, weighted: 0 };
    const s = scenarioBoardings.get(id) ?? { count: 0, weighted: 0 };
    const isCanceled = canceled.has(id);
    if (!isCanceled && b.count === s.count) continue;
    const indexed = baseline.index.byInstanceId.get(id);
    if (!indexed) continue;
    serviceDeltas.push({
      tripInstanceId: id,
      trip: indexed.trip,
      day: indexed.day,
      routeName: indexed.route.name,
      category: indexed.route.category,
      headsign: indexed.headsign,
      trainNumber: indexed.trainNumber,
      canceled: isCanceled,
      baselineBoardings: b.count,
      scenarioBoardings: s.count,
      deltaBoardings: s.count - b.count,
      baselineWeighted: Math.round(b.weighted),
      scenarioWeighted: Math.round(s.weighted),
    });
  }
  serviceDeltas.sort(
    (a, b) =>
      Number(b.canceled) - Number(a.canceled) ||
      Math.abs(b.deltaBoardings) - Math.abs(a.deltaBoardings) ||
      a.trip - b.trip,
  );

  return {
    ok: true,
    canonicalKey: validated.canonicalKey,
    scenario: validated.scenario,
    baselineId: baseline.baselineId,
    serviceDate: baseline.serviceDate,
    solverCoverage: "exhaustive_within_horizon",
    canceledTripInstanceIds: canceled,
    outcomes,
    affectedOutcomes,
    metrics: {
      totalDemands: outcomes.length,
      directlyExposedDemands,
      directlyExposedPeople: exposedPeople.size,
      changedDemands,
      changedPeople: changedPeople.size,
      completedBoth,
      completedUnchanged,
      completedChanged,
      lostCompletion,
      gainedCompletion,
      incompleteBoth,
      removedDemand,
      unresolved,
      arrivalDelta: summarizeDeltas(arrivalDeltas),
      elapsedDelta: summarizeDeltas(elapsedDeltas),
      waitDelta: summarizeDeltas(waitDeltas),
      totalBaselineBoardings,
      totalScenarioBoardings,
    },
    serviceDeltas,
    computeMs: Math.round(performance.now() - started),
  };
}

function addCount(
  map: Map<string, { count: number; weighted: number }>,
  key: string,
  weight: number,
): void {
  const prev = map.get(key);
  if (prev) {
    prev.count += 1;
    prev.weighted += weight;
  } else {
    map.set(key, { count: 1, weighted: weight });
  }
}

function sameItinerary(a: TransitItinerary | null, b: TransitItinerary | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return a.key === b.key && a.arrivalMs === b.arrivalMs && a.startMs === b.startMs;
}

function findDivergence(
  baseline: TransitItinerary | null,
  scenario: TransitItinerary | null,
  canceled: ReadonlySet<string>,
): DivergencePoint | null {
  if (!baseline || sameItinerary(baseline, scenario)) return null;
  const hit = baseline.legs.find((leg) => canceled.has(leg.tripInstanceId)) ?? baseline.legs[0]!;
  return {
    timeMs: hit.departureMs,
    stopNumber: hit.boardStopNumber,
    stopName: hit.boardStopName,
    reason: canceled.has(hit.tripInstanceId)
      ? `${hit.route.name} (${formatHHMM(hit.departureMs)} from ${hit.boardStopName}) canceled`
      : `Itinerary changed at ${hit.boardStopName}`,
  };
}

function explainOutcome(
  demand: PilotDemand,
  baseline: TransitItinerary | null,
  scenario: TransitItinerary | null,
  canceled: ReadonlySet<string>,
  partition: OutcomePartition,
): string {
  if (!baseline && !scenario) {
    return `No rail connection in the search window for ${demand.originName} → ${demand.destinationName}.`;
  }
  if (baseline && scenario && sameItinerary(baseline, scenario)) {
    return `Unchanged: rides ${baseline.legs.map((l) => l.route.name).join(" → ")}, arrives ${formatHHMM(baseline.arrivalMs)}.`;
  }
  const hit = baseline?.legs.find((leg) => canceled.has(leg.tripInstanceId));
  const cause = hit
    ? `${hit.route.name} at ${formatHHMM(hit.departureMs)} from ${hit.boardStopName} was canceled`
    : "service changed";

  if (partition === "lost_completion" || partition === "unresolved") {
    return `${cause}. No feasible rail alternative found within the advance-notice search window before the next planned activity.`;
  }
  if (baseline && scenario) {
    const diffMin = Math.round((scenario.arrivalMs - baseline.arrivalMs) / 60_000);
    const shift =
      diffMin === 0
        ? "same arrival time"
        : diffMin > 0
          ? `+${diffMin} min later`
          : `${diffMin} min earlier`;
    const replacement = scenario.legs
      .map((l) => `${l.route.name} (${formatHHMM(l.departureMs)})`)
      .join(" → ");
    return `${cause}. Replanned to ${replacement}, arriving ${formatHHMM(scenario.arrivalMs)} (${shift}).`;
  }
  return "New connection became feasible.";
}

/** Nearest-rank percentile summary strictly over paired completions. */
export function summarizeDeltas(values: readonly number[]): DeltaSummary {
  if (values.length === 0) {
    return {
      count: 0,
      meanSeconds: null,
      medianSeconds: null,
      p95Seconds: null,
      totalPersonMinutes: 0,
      delayedCount: 0,
      savedCount: 0,
    };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
  const p95Index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return {
    count: sorted.length,
    meanSeconds: Math.round(sum / sorted.length),
    medianSeconds: median,
    p95Seconds: sorted[p95Index]!,
    totalPersonMinutes: Math.round(sum / 60),
    delayedCount: sorted.filter((v) => v > 0).length,
    savedCount: sorted.filter((v) => v < 0).length,
  };
}
