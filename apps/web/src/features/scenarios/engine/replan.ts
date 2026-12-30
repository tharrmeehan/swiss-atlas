/**
 * Pure scenario evaluation, deterministic replanning, transfer accounting and paired metrics
 * (WP 03, WP 05, WP 08).
 *
 * Never mutates the baseline or timetable. Guarantees no-op invariance (empty interventions produce
 * zero changed outcomes and zero deltas).
 */
import type { PrimaryMode, ResourceDelta } from "./households";
import type { PilotBaseline, PilotDemand } from "./pilot";
import type { RoadEdgeDelta } from "./roads";
import { validateScenario, type ScenarioDefinition, type ValidationIssue } from "./schema";
import {
  applyTransitSupplyEdits,
  DEFAULT_EARLIEST_OFFSET_S,
  DEFAULT_LATEST_OFFSET_S,
  DEFAULT_MIN_TRANSFER_S,
  DEFAULT_WALK_ACCESS_S,
  DEFAULT_WALK_EGRESS_S,
  formatHHMM,
  searchConnections,
  type DeparturePolicy,
  type HypotheticalTripSpec,
  type PilotStopIndex,
  type RejectedCandidate,
  type SolverCoverage,
  type TransitItinerary,
  type TripDelaySpec,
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

export type TransferStatus =
  "none" | "preserved" | "missed_transfer" | "canceled_leg" | "voluntary_change";

export type TransferAssessment = {
  readonly status: TransferStatus;
  readonly hubStopNumber: number | null;
  readonly hubStopName: string | null;
  readonly originalMarginSeconds: number | null;
  readonly revisedMarginSeconds: number | null;
};

export type LegDelta = {
  readonly originalTrips: readonly string[];
  readonly replacementTrips: readonly string[];
  readonly plannedDepartureMs: number;
  readonly baselineArrivalMs: number | null;
  readonly scenarioArrivalMs: number | null;
  readonly baselineWaitSeconds: number | null;
  readonly scenarioWaitSeconds: number | null;
  readonly baselineWalkSeconds: number | null;
  readonly scenarioWalkSeconds: number | null;
  readonly baselineRideSeconds: number | null;
  readonly scenarioRideSeconds: number | null;
  readonly baselineTransfers: number | null;
  readonly scenarioTransfers: number | null;
  readonly transferDelta: number | null;
};

export type PairedOutcome = {
  readonly demand: PilotDemand;
  readonly partition: OutcomePartition;
  readonly directlyExposed: boolean;
  readonly indirectlyAffected: boolean;
  readonly changed: boolean;
  readonly baselineMode: PrimaryMode;
  readonly scenarioMode: PrimaryMode;
  readonly baseline: TransitItinerary | null;
  readonly scenario: TransitItinerary | null;
  /** Scenario minus baseline, strictly null unless partition === "completed_both". */
  readonly arrivalDeltaSeconds: number | null;
  readonly elapsedDeltaSeconds: number | null;
  readonly waitDeltaSeconds: number | null;
  readonly transfer: TransferAssessment;
  readonly legDelta: LegDelta;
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
  readonly delayedSeconds: number;
  readonly hypothetical: boolean;
  readonly baselineBoardings: number;
  readonly scenarioBoardings: number;
  readonly deltaBoardings: number;
  readonly baselineWeighted: number;
  readonly scenarioWeighted: number;
};

export type DeltaSummary = {
  /** Denominator: paired completed journeys only. Never includes lost or unresolved journeys. */
  readonly count: number;
  readonly meanSeconds: number | null;
  readonly medianSeconds: number | null;
  /** Nearest-rank 95th percentile (`sorted[ceil(0.95 * n) - 1]`). */
  readonly p95Seconds: number | null;
  readonly totalPersonMinutes: number;
  readonly positiveDelayPersonMinutes: number;
  readonly savedPersonMinutes: number;
  readonly delayedCount: number;
  readonly savedCount: number;
  readonly unchangedCount: number;
  /** Weighted statistics kept strictly separate from unweighted record counts. */
  readonly weightedDenominator: number;
  readonly weightedMeanSeconds: number | null;
  readonly weightedTotalPersonMinutes: number;
};

export type ModeTransitionEntry = {
  readonly fromMode: PrimaryMode;
  readonly toMode: PrimaryMode;
  readonly count: number;
  readonly weightedPeople: number;
};

export type ScenarioMetrics = {
  readonly totalDemands: number;
  readonly totalBaselineCompletions: number;
  readonly totalScenarioCompletions: number;
  readonly directlyExposedDemands: number;
  readonly directlyExposedPeople: number;
  readonly indirectlyAffectedDemands: number;
  readonly indirectlyAffectedPeople: number;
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
  /** Still-operating baseline connections broken by timing rule (distinct from cancellations). */
  readonly missedBaselineTransfers: number;
  readonly canceledBaselineTransfers: number;
  readonly voluntaryTransferChanges: number;
  readonly arrivalDelta: DeltaSummary;
  readonly elapsedDelta: DeltaSummary;
  readonly waitDelta: DeltaSummary;
  readonly modeTransitions: readonly ModeTransitionEntry[];
  readonly totalBaselineBoardings: number;
  readonly totalScenarioBoardings: number;
};

export type ExperimentProvenance = {
  readonly baselineId: string;
  readonly scenarioId: string;
  readonly feedVersion: string;
  readonly populationBuildId: string;
  readonly pilotScope: string;
  readonly serviceDate: string;
  readonly timeZone: string;
  readonly seed: number;
  readonly noticePolicy: "advance";
  readonly plannerVersion: string;
  readonly parameters: {
    readonly earliestOffsetSeconds: number;
    readonly latestOffsetSeconds: number;
    readonly minTransferSeconds: number;
    readonly walkAccessSeconds: number;
    readonly walkEgressSeconds: number;
    readonly departurePolicy: DeparturePolicy;
    readonly maxCandidates: number | null;
  };
  readonly solverCoverage: SolverCoverage;
};

export type RunDiagnostics = {
  readonly totalInputs: number;
  readonly directlyExposed: number;
  readonly changedCount: number;
  readonly unresolvedCount: number;
  readonly cacheHit: boolean;
  readonly stageTimingsMs: {
    readonly validationMs: number;
    readonly supplyEditMs: number;
    readonly replanMs: number;
    readonly ledgerMs: number;
    readonly totalMs: number;
  };
};

export type ScenarioResult = {
  readonly ok: true;
  readonly canonicalKey: string;
  readonly scenario: ScenarioDefinition;
  readonly baselineId: string;
  readonly serviceDate: string;
  readonly solverCoverage: SolverCoverage;
  readonly experiment: ExperimentProvenance;
  readonly canceledTripInstanceIds: ReadonlySet<string>;
  readonly delayedTrips: ReadonlyMap<string, TripDelaySpec>;
  readonly addedTripInstanceIds: ReadonlySet<string>;
  readonly outcomes: readonly PairedOutcome[];
  readonly affectedOutcomes: readonly PairedOutcome[];
  readonly metrics: ScenarioMetrics;
  readonly serviceDeltas: readonly ServiceBoardingDelta[];
  readonly edgeDeltas: readonly RoadEdgeDelta[];
  readonly resourceDeltas: readonly ResourceDelta[];
  readonly diagnostics: RunDiagnostics;
  readonly computeMs: number;
};

export type ScenarioRunOutcome =
  ScenarioResult | { readonly ok: false; readonly issues: readonly ValidationIssue[] };

export type RunScenarioOptions = {
  readonly earliestOffsetSeconds?: number;
  readonly latestOffsetSeconds?: number;
  readonly minTransferSeconds?: number;
  readonly walkAccessSeconds?: number;
  readonly walkEgressSeconds?: number;
  readonly departurePolicy?: DeparturePolicy;
  /** Optional cap on candidates per demand (used to verify bounded vs exhaustive coverage). */
  readonly maxCandidates?: number | null;
  /** Optional per-demand cap override (for testing truncated search on a single commuter). */
  readonly maxCandidatesByDemandId?: ReadonlyMap<string, number>;
};

/** Evaluates a scenario definition against an immutable frozen baseline. */
export function runScenario(
  baseline: PilotBaseline,
  scenario: ScenarioDefinition,
  options: RunScenarioOptions = {},
): ScenarioRunOutcome {
  const started = performance.now();
  const validated = validateScenario(scenario, baseline.context);
  const validationMs = Math.round(performance.now() - started);
  if (!validated.ok) return validated;

  const earliestOffsetS = options.earliestOffsetSeconds ?? DEFAULT_EARLIEST_OFFSET_S;
  const latestOffsetS = options.latestOffsetSeconds ?? DEFAULT_LATEST_OFFSET_S;
  const minTransferS = options.minTransferSeconds ?? DEFAULT_MIN_TRANSFER_S;
  const walkAccessS = options.walkAccessSeconds ?? DEFAULT_WALK_ACCESS_S;
  const walkEgressS = options.walkEgressSeconds ?? DEFAULT_WALK_EGRESS_S;
  const departurePolicy = options.departurePolicy ?? "advance_retime";
  const defaultMaxCandidates = options.maxCandidates ?? null;

  const supplyStart = performance.now();
  const canceled = new Set<string>();
  const delays = new Map<string, TripDelaySpec>();
  const additions: HypotheticalTripSpec[] = [];
  const addedTripIds = new Set<string>();
  let wfhRule: { fraction: number; purposeFilter: "work" | "work_and_education" } | null = null;

  for (const edit of validated.scenario.interventions) {
    if (edit.kind === "cancel_trip") {
      canceled.add(edit.tripInstanceId);
    } else if (edit.kind === "delay_trip") {
      delays.set(edit.tripInstanceId, {
        fromStopSequence: edit.fromStopSequence,
        delaySeconds: edit.delaySeconds,
      });
    } else if (edit.kind === "add_trip") {
      additions.push({
        templateTripInstanceId: edit.templateTripInstanceId,
        newTripInstanceId: edit.newTripInstanceId,
        departureShiftSeconds: edit.departureShiftSeconds,
        label: edit.label,
      });
      addedTripIds.add(edit.newTripInstanceId);
    } else if (edit.kind === "reduce_commute_demand") {
      wfhRule = {
        fraction: edit.fraction,
        purposeFilter: edit.purposeFilter ?? "work",
      };
    }
  }

  let scenarioIndex: PilotStopIndex;
  try {
    scenarioIndex = applyTransitSupplyEdits(baseline.index, delays, additions);
  } catch (error) {
    return {
      ok: false,
      issues: [
        {
          path: "interventions",
          message: error instanceof Error ? error.message : String(error),
        },
      ],
    };
  }
  const supplyEditMs = Math.round(performance.now() - supplyStart);

  const replanStart = performance.now();
  const hasTransitEdits = canceled.size > 0 || delays.size > 0 || additions.length > 0;

  const outcomes: PairedOutcome[] = [];
  const affectedOutcomes: PairedOutcome[] = [];
  const exposedPeople = new Set<number>();
  const indirectPeople = new Set<number>();
  const changedPeople = new Set<number>();

  const baselineBoardings = new Map<string, { count: number; weighted: number }>();
  const scenarioBoardings = new Map<string, { count: number; weighted: number }>();
  const transitionMap = new Map<
    string,
    { fromMode: PrimaryMode; toMode: PrimaryMode; count: number; weightedPeople: number }
  >();

  let totalBaselineCompletions = 0;
  let totalScenarioCompletions = 0;
  let directlyExposedDemands = 0;
  let indirectlyAffectedDemands = 0;
  let changedDemands = 0;
  let completedBoth = 0;
  let completedUnchanged = 0;
  let completedChanged = 0;
  let lostCompletion = 0;
  let gainedCompletion = 0;
  let incompleteBoth = 0;
  let removedDemand = 0;
  let unresolved = 0;
  let missedBaselineTransfers = 0;
  let canceledBaselineTransfers = 0;
  let voluntaryTransferChanges = 0;
  let overallCoverage: SolverCoverage = "exhaustive_within_horizon";

  const arrivalSamples: { value: number; weight: number }[] = [];
  const elapsedSamples: { value: number; weight: number }[] = [];
  const waitSamples: { value: number; weight: number }[] = [];
  let totalBaselineBoardings = 0;
  let totalScenarioBoardings = 0;

  for (const base of baseline.assignments) {
    const { demand, itinerary: basePlan } = base;
    if (basePlan) {
      totalBaselineCompletions += 1;
      for (const leg of basePlan.legs) {
        totalBaselineBoardings += 1;
        addCount(baselineBoardings, leg.tripInstanceId, demand.weight);
      }
    }

    // Precedence 1: work-from-home demand suppression removes eligible commuting tours first,
    // retaining home activity and reporting suppressed demand separately from stranded travelers.
    const suppressedByWfh =
      wfhRule !== null &&
      isEligibleForWfh(demand.purpose, wfhRule.purposeFilter) &&
      isPersonSelectedForWfh(demand.person, validated.scenario.seed, wfhRule.fraction);

    const exposed =
      suppressedByWfh ||
      (basePlan !== null &&
        basePlan.legs.some(
          (leg) => canceled.has(leg.tripInstanceId) || delays.has(leg.tripInstanceId),
        ));
    if (exposed) {
      directlyExposedDemands += 1;
      exposedPeople.add(demand.person);
    }

    const maxCandidates =
      options.maxCandidatesByDemandId?.get(demand.demandId) ?? defaultMaxCandidates;

    // Recompute deterministically for every demand (no-op gives identical best plan).
    const search = suppressedByWfh
      ? {
          best: null,
          rejected: [] as readonly RejectedCandidate[],
          coverage: "exhaustive_within_horizon" as SolverCoverage,
        }
      : !hasTransitEdits && maxCandidates === null
        ? {
            best: basePlan,
            rejected: base.rejected,
            coverage: base.coverage,
          }
        : searchConnections(
            scenarioIndex,
            {
              originStop: demand.originStop,
              destinationStop: demand.destinationStop,
              plannedDepartureMs: demand.plannedDepartureMs,
              earliestDepartureMs: demand.plannedDepartureMs + earliestOffsetS * 1000,
              latestDepartureMs: demand.plannedDepartureMs + latestOffsetS * 1000,
              latestArrivalMs: demand.latestArrivalMs,
              minTransferSeconds: minTransferS,
              walkAccessSeconds: walkAccessS,
              walkEgressSeconds: walkEgressS,
              departurePolicy,
              maxCandidates,
            },
            canceled,
          );

    if (search.coverage === "bounded_alternatives") {
      overallCoverage = "bounded_alternatives";
    }

    const nextPlan = search.best;
    if (nextPlan) {
      totalScenarioCompletions += 1;
      for (const leg of nextPlan.legs) {
        totalScenarioBoardings += 1;
        addCount(scenarioBoardings, leg.tripInstanceId, demand.weight);
      }
    }

    let partition: OutcomePartition;
    if (suppressedByWfh) {
      partition = "removed_demand";
      removedDemand += 1;
    } else if (basePlan && nextPlan) {
      partition = "completed_both";
      completedBoth += 1;
    } else if (basePlan && !nextPlan) {
      // Never count a truncated/bounded search failure as proven loss of access.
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

    const indirectlyAffected = !exposed && changed;
    if (indirectlyAffected) {
      indirectlyAffectedDemands += 1;
      indirectPeople.add(demand.person);
    }

    const baselineMode: PrimaryMode = basePlan ? "rail" : "none";
    const scenarioMode: PrimaryMode = nextPlan ? "rail" : "none";
    const transKey = `${baselineMode}>${scenarioMode}`;
    const trans = transitionMap.get(transKey);
    if (trans) {
      trans.count += 1;
      trans.weightedPeople += demand.weight;
    } else {
      transitionMap.set(transKey, {
        fromMode: baselineMode,
        toMode: scenarioMode,
        count: 1,
        weightedPeople: demand.weight,
      });
    }

    // Evaluate baseline transfer survival independently of candidate pruning.
    const { assessment: transfer, extraRejected } = assessBaselineTransfer(
      basePlan,
      nextPlan,
      scenarioIndex,
      canceled,
      minTransferS,
      walkEgressS,
    );
    if (transfer.status === "missed_transfer") missedBaselineTransfers += 1;
    else if (transfer.status === "canceled_leg") canceledBaselineTransfers += 1;
    else if (transfer.status === "voluntary_change") voluntaryTransferChanges += 1;

    const rejectedCandidates = mergeRejected(search.rejected, extraRejected);

    const arrivalDeltaSeconds =
      basePlan && nextPlan ? Math.round((nextPlan.arrivalMs - basePlan.arrivalMs) / 1000) : null;
    const elapsedDeltaSeconds =
      basePlan && nextPlan ? nextPlan.elapsedSeconds - basePlan.elapsedSeconds : null;
    const waitDeltaSeconds =
      basePlan && nextPlan ? nextPlan.waitSeconds - basePlan.waitSeconds : null;

    if (arrivalDeltaSeconds !== null) {
      arrivalSamples.push({ value: arrivalDeltaSeconds, weight: demand.weight });
    }
    if (elapsedDeltaSeconds !== null) {
      elapsedSamples.push({ value: elapsedDeltaSeconds, weight: demand.weight });
    }
    if (waitDeltaSeconds !== null) {
      waitSamples.push({ value: waitDeltaSeconds, weight: demand.weight });
    }

    const legDelta = buildLegDelta(demand, basePlan, nextPlan);
    const firstDivergence = findDivergence(basePlan, nextPlan, canceled, delays, transfer);
    const explanation = explainOutcome(
      demand,
      basePlan,
      nextPlan,
      canceled,
      delays,
      transfer,
      partition,
    );

    const paired: PairedOutcome = {
      demand,
      partition,
      directlyExposed: exposed,
      indirectlyAffected,
      changed,
      baselineMode,
      scenarioMode,
      baseline: basePlan,
      scenario: nextPlan,
      arrivalDeltaSeconds,
      elapsedDeltaSeconds,
      waitDeltaSeconds,
      transfer,
      legDelta,
      firstDivergence,
      explanation,
      rejectedCandidates,
      coverage: search.coverage,
    };
    outcomes.push(paired);
    if (exposed || changed) affectedOutcomes.push(paired);
  }
  const replanMs = Math.round(performance.now() - replanStart);

  const ledgerStart = performance.now();
  // Sort affected riders: lost/unresolved first, then largest arrival shift, then person id.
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
    ...delays.keys(),
    ...addedTripIds,
    ...baselineBoardings.keys(),
    ...scenarioBoardings.keys(),
  ]);
  const serviceDeltas: ServiceBoardingDelta[] = [];
  for (const id of touchedTrips) {
    const b = baselineBoardings.get(id) ?? { count: 0, weighted: 0 };
    const s = scenarioBoardings.get(id) ?? { count: 0, weighted: 0 };
    const isCanceled = canceled.has(id);
    const delayedSeconds = delays.get(id)?.delaySeconds ?? 0;
    const isHypothetical = addedTripIds.has(id);
    if (!isCanceled && delayedSeconds === 0 && !isHypothetical && b.count === s.count) continue;
    const indexed = scenarioIndex.byInstanceId.get(id) ?? baseline.index.byInstanceId.get(id);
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
      delayedSeconds,
      hypothetical: isHypothetical,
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
      Number(b.hypothetical) - Number(a.hypothetical) ||
      Number(b.delayedSeconds > 0) - Number(a.delayedSeconds > 0) ||
      Math.abs(b.deltaBoardings) - Math.abs(a.deltaBoardings) ||
      a.trip - b.trip,
  );

  const modeTransitions: ModeTransitionEntry[] = [...transitionMap.values()]
    .map((entry) => ({
      fromMode: entry.fromMode,
      toMode: entry.toMode,
      count: entry.count,
      weightedPeople: Math.round(entry.weightedPeople),
    }))
    .sort((a, b) => a.fromMode.localeCompare(b.fromMode) || a.toMode.localeCompare(b.toMode));

  const ledgerMs = Math.round(performance.now() - ledgerStart);
  const totalMs = Math.round(performance.now() - started);

  return {
    ok: true,
    canonicalKey: validated.canonicalKey,
    scenario: validated.scenario,
    baselineId: baseline.baselineId,
    serviceDate: baseline.serviceDate,
    solverCoverage: overallCoverage,
    experiment: {
      baselineId: baseline.baselineId,
      scenarioId: validated.canonicalKey,
      feedVersion: baseline.feedVersion,
      populationBuildId: baseline.populationBuildId,
      pilotScope: baseline.scope,
      serviceDate: baseline.serviceDate,
      timeZone: validated.scenario.timeZone,
      seed: validated.scenario.seed,
      noticePolicy: validated.scenario.noticePolicy,
      plannerVersion: baseline.context.plannerVersion,
      parameters: {
        earliestOffsetSeconds: earliestOffsetS,
        latestOffsetSeconds: latestOffsetS,
        minTransferSeconds: minTransferS,
        walkAccessSeconds: walkAccessS,
        walkEgressSeconds: walkEgressS,
        departurePolicy,
        maxCandidates: defaultMaxCandidates,
      },
      solverCoverage: overallCoverage,
    },
    canceledTripInstanceIds: canceled,
    delayedTrips: delays,
    addedTripInstanceIds: addedTripIds,
    outcomes,
    affectedOutcomes,
    metrics: {
      totalDemands: outcomes.length,
      totalBaselineCompletions,
      totalScenarioCompletions,
      directlyExposedDemands,
      directlyExposedPeople: exposedPeople.size,
      indirectlyAffectedDemands,
      indirectlyAffectedPeople: indirectPeople.size,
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
      missedBaselineTransfers,
      canceledBaselineTransfers,
      voluntaryTransferChanges,
      arrivalDelta: summarizeWeightedDeltas(arrivalSamples),
      elapsedDelta: summarizeWeightedDeltas(elapsedSamples),
      waitDelta: summarizeWeightedDeltas(waitSamples),
      modeTransitions,
      totalBaselineBoardings,
      totalScenarioBoardings,
    },
    serviceDeltas,
    edgeDeltas: [],
    resourceDeltas: [],
    diagnostics: {
      totalInputs: outcomes.length,
      directlyExposed: directlyExposedDemands,
      changedCount: changedDemands,
      unresolvedCount: unresolved,
      cacheHit: false,
      stageTimingsMs: {
        validationMs,
        supplyEditMs,
        replanMs,
        ledgerMs,
        totalMs,
      },
    },
    computeMs: totalMs,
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
  return (
    a.key === b.key &&
    a.arrivalMs === b.arrivalMs &&
    a.startMs === b.startMs &&
    a.elapsedSeconds === b.elapsedSeconds &&
    a.waitSeconds === b.waitSeconds
  );
}

function assessBaselineTransfer(
  baseline: TransitItinerary | null,
  scenario: TransitItinerary | null,
  scenarioIndex: PilotStopIndex,
  canceled: ReadonlySet<string>,
  minTransferS: number,
  walkEgressS: number,
): { assessment: TransferAssessment; extraRejected: RejectedCandidate | null } {
  if (!baseline || baseline.legs.length < 2) {
    return {
      assessment: {
        status: "none",
        hubStopNumber: null,
        hubStopName: null,
        originalMarginSeconds: null,
        revisedMarginSeconds: null,
      },
      extraRejected: null,
    };
  }
  const leg1 = baseline.legs[0]!;
  const leg2 = baseline.legs[1]!;
  const originalMargin = baseline.transferMarginSeconds;

  if (canceled.has(leg1.tripInstanceId) || canceled.has(leg2.tripInstanceId)) {
    return {
      assessment: {
        status: "canceled_leg",
        hubStopNumber: leg1.alightStopNumber,
        hubStopName: leg1.alightStopName,
        originalMarginSeconds: originalMargin,
        revisedMarginSeconds: null,
      },
      extraRejected: null,
    };
  }

  const scenTrip1 = scenarioIndex.byInstanceId.get(leg1.tripInstanceId);
  const scenTrip2 = scenarioIndex.byInstanceId.get(leg2.tripInstanceId);
  const call1 = scenTrip1?.calls.find((c) => c.position === leg1.alightPosition);
  const call2 = scenTrip2?.calls.find((c) => c.position === leg2.boardPosition);
  const call2Dest = scenTrip2?.calls.find((c) => c.position === leg2.alightPosition);
  const call1Board = scenTrip1?.calls.find((c) => c.position === leg1.boardPosition);

  if (!call1 || !call2) {
    return {
      assessment: {
        status: "preserved",
        hubStopNumber: leg1.alightStopNumber,
        hubStopName: leg1.alightStopName,
        originalMarginSeconds: originalMargin,
        revisedMarginSeconds: originalMargin,
      },
      extraRejected: null,
    };
  }

  const revisedGapS = Math.round((call2.departureMs - call1.arrivalMs) / 1000);
  const revisedMarginS = revisedGapS - minTransferS;

  if (revisedMarginS < 0) {
    const deficitS = -revisedMarginS;
    const key = `${leg1.tripInstanceId}>${leg2.tripInstanceId}`;
    return {
      assessment: {
        status: "missed_transfer",
        hubStopNumber: leg1.alightStopNumber,
        hubStopName: leg1.alightStopName,
        originalMarginSeconds: originalMargin,
        revisedMarginSeconds: revisedMarginS,
      },
      extraRejected: {
        key,
        label: `${leg1.route.name} (${formatHHMM(call1Board?.departureMs ?? leg1.departureMs)} ${leg1.boardStopName} → ${leg1.alightStopName}) → ${leg2.route.name} (${formatHHMM(call2.departureMs)} ${leg2.boardStopName} → ${leg2.alightStopName})`,
        tripInstanceIds: [leg1.tripInstanceId, leg2.tripInstanceId],
        departureMs: call1Board?.departureMs ?? leg1.departureMs,
        arrivalMs: call2Dest ? call2Dest.arrivalMs + walkEgressS * 1000 : null,
        reason: "missed_transfer",
        detail: `Missed ${leg2.route.name} at ${leg1.alightStopName} by ${deficitS} s (${revisedGapS} s available vs ${minTransferS} s minimum)`,
        transferGapSeconds: revisedGapS,
        requiredTransferSeconds: minTransferS,
      },
    };
  }

  const keptSamePair = scenario?.key === baseline.key;
  return {
    assessment: {
      status: keptSamePair ? "preserved" : "voluntary_change",
      hubStopNumber: leg1.alightStopNumber,
      hubStopName: leg1.alightStopName,
      originalMarginSeconds: originalMargin,
      revisedMarginSeconds: revisedMarginS,
    },
    extraRejected: null,
  };
}

function mergeRejected(
  existing: readonly RejectedCandidate[],
  extra: RejectedCandidate | null,
): readonly RejectedCandidate[] {
  if (!extra) return existing;
  if (existing.some((r) => r.key === extra.key)) return existing;
  return [extra, ...existing].slice(0, 8);
}

function buildLegDelta(
  demand: PilotDemand,
  baseline: TransitItinerary | null,
  scenario: TransitItinerary | null,
): LegDelta {
  return {
    originalTrips: baseline ? baseline.legs.map((l) => l.tripInstanceId) : [],
    replacementTrips: scenario ? scenario.legs.map((l) => l.tripInstanceId) : [],
    plannedDepartureMs: demand.plannedDepartureMs,
    baselineArrivalMs: baseline?.arrivalMs ?? null,
    scenarioArrivalMs: scenario?.arrivalMs ?? null,
    baselineWaitSeconds: baseline?.waitSeconds ?? null,
    scenarioWaitSeconds: scenario?.waitSeconds ?? null,
    baselineWalkSeconds: baseline?.walkSeconds ?? null,
    scenarioWalkSeconds: scenario?.walkSeconds ?? null,
    baselineRideSeconds: baseline?.rideSeconds ?? null,
    scenarioRideSeconds: scenario?.rideSeconds ?? null,
    baselineTransfers: baseline?.transfers ?? null,
    scenarioTransfers: scenario?.transfers ?? null,
    transferDelta: baseline && scenario ? scenario.transfers - baseline.transfers : null,
  };
}

function findDivergence(
  baseline: TransitItinerary | null,
  scenario: TransitItinerary | null,
  canceled: ReadonlySet<string>,
  delays: ReadonlyMap<string, TripDelaySpec>,
  transfer: TransferAssessment,
): DivergencePoint | null {
  if (!baseline || sameItinerary(baseline, scenario)) return null;
  const canceledHit = baseline.legs.find((leg) => canceled.has(leg.tripInstanceId));
  if (canceledHit) {
    return {
      timeMs: canceledHit.departureMs,
      stopNumber: canceledHit.boardStopNumber,
      stopName: canceledHit.boardStopName,
      reason: `${canceledHit.route.name} (${formatHHMM(canceledHit.departureMs)} from ${canceledHit.boardStopName}) canceled`,
    };
  }
  const delayedHit = baseline.legs.find((leg) => delays.has(leg.tripInstanceId));
  if (delayedHit) {
    const delayMin = Math.round(delays.get(delayedHit.tripInstanceId)!.delaySeconds / 60);
    if (transfer.status === "missed_transfer" && transfer.hubStopNumber !== null) {
      const deficitMin = Math.ceil(-(transfer.revisedMarginSeconds ?? 0) / 60);
      return {
        timeMs: delayedHit.arrivalMs + delays.get(delayedHit.tripInstanceId)!.delaySeconds * 1000,
        stopNumber: transfer.hubStopNumber,
        stopName: transfer.hubStopName ?? delayedHit.alightStopName,
        reason: `${delayedHit.route.name} delayed +${delayMin} min; missed connection at ${transfer.hubStopName ?? delayedHit.alightStopName} by ${deficitMin} min`,
      };
    }
    return {
      timeMs: delayedHit.departureMs,
      stopNumber: delayedHit.boardStopNumber,
      stopName: delayedHit.boardStopName,
      reason: `${delayedHit.route.name} (${formatHHMM(delayedHit.departureMs)} from ${delayedHit.boardStopName}) delayed +${delayMin} min`,
    };
  }
  const first = baseline.legs[0]!;
  return {
    timeMs: first.departureMs,
    stopNumber: first.boardStopNumber,
    stopName: first.boardStopName,
    reason: `Itinerary changed at ${first.boardStopName}`,
  };
}

function explainOutcome(
  demand: PilotDemand,
  baseline: TransitItinerary | null,
  scenario: TransitItinerary | null,
  canceled: ReadonlySet<string>,
  delays: ReadonlyMap<string, TripDelaySpec>,
  transfer: TransferAssessment,
  partition: OutcomePartition,
): string {
  if (partition === "removed_demand") {
    return `Commute suppressed under work-from-home assumption: home activity retained and transit/vehicle demand released (not counted as a stranded traveler).`;
  }
  if (!baseline && !scenario) {
    return `No rail connection in the search window for ${demand.originName} → ${demand.destinationName}.`;
  }
  if (baseline && scenario && sameItinerary(baseline, scenario)) {
    return `Unchanged: rides ${baseline.legs.map((l) => l.route.name).join(" → ")}, arrives ${formatHHMM(baseline.arrivalMs)}.`;
  }

  const canceledHit = baseline?.legs.find((leg) => canceled.has(leg.tripInstanceId));
  const delayedHit = baseline?.legs.find((leg) => delays.has(leg.tripInstanceId));
  const usedHypothetical = scenario?.legs.find((leg) => leg.hypothetical);
  let cause = "service changed";
  if (canceledHit) {
    cause = `${canceledHit.route.name} at ${formatHHMM(canceledHit.departureMs)} from ${canceledHit.boardStopName} was canceled`;
  } else if (delayedHit) {
    const mins = Math.round(delays.get(delayedHit.tripInstanceId)!.delaySeconds / 60);
    if (transfer.status === "missed_transfer" && baseline && baseline.legs[1]) {
      const deficitS = -(transfer.revisedMarginSeconds ?? 0);
      const deficitLabel = deficitS % 60 === 0 ? `${deficitS / 60} min` : `${deficitS} s`;
      cause = `${delayedHit.route.name} was delayed +${mins} min and missed ${baseline.legs[1].route.name} at ${transfer.hubStopName} by ${deficitLabel}`;
    } else {
      cause = `${delayedHit.route.name} at ${formatHHMM(delayedHit.departureMs)} from ${delayedHit.boardStopName} was delayed +${mins} min`;
    }
  } else if (usedHypothetical) {
    cause = `Hypothetical extra ${usedHypothetical.route.name} (${formatHHMM(usedHypothetical.departureMs)} from ${usedHypothetical.boardStopName}) offered an improved option`;
  }

  if (partition === "unresolved") {
    return `${cause}. Search reached its candidate limit before finding a feasible alternative (unresolved, not confirmed disconnected).`;
  }
  if (partition === "lost_completion") {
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

/** Nearest-rank percentile summary strictly over paired completions (unweighted shorthand). */
export function summarizeDeltas(values: readonly number[]): DeltaSummary {
  return summarizeWeightedDeltas(values.map((value) => ({ value, weight: 1 })));
}

/** Nearest-rank percentile summary with separate unweighted and weighted denominators. */
export function summarizeWeightedDeltas(
  samples: readonly { readonly value: number; readonly weight: number }[],
): DeltaSummary {
  if (samples.length === 0) {
    return {
      count: 0,
      meanSeconds: null,
      medianSeconds: null,
      p95Seconds: null,
      totalPersonMinutes: 0,
      positiveDelayPersonMinutes: 0,
      savedPersonMinutes: 0,
      delayedCount: 0,
      savedCount: 0,
      unchangedCount: 0,
      weightedDenominator: 0,
      weightedMeanSeconds: null,
      weightedTotalPersonMinutes: 0,
    };
  }
  const sorted = samples.map((s) => s.value).sort((a, b) => a - b);
  let sum = 0;
  let posSum = 0;
  let negSum = 0;
  let delayedCount = 0;
  let savedCount = 0;
  let unchangedCount = 0;
  for (const v of sorted) {
    sum += v;
    if (v > 0) {
      posSum += v;
      delayedCount += 1;
    } else if (v < 0) {
      negSum += -v;
      savedCount += 1;
    } else {
      unchangedCount += 1;
    }
  }

  let weightedDenom = 0;
  let weightedSum = 0;
  for (const s of samples) {
    weightedDenom += s.weight;
    weightedSum += s.value * s.weight;
  }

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
    positiveDelayPersonMinutes: Math.round(posSum / 60),
    savedPersonMinutes: Math.round(negSum / 60),
    delayedCount,
    savedCount,
    unchangedCount,
    weightedDenominator: Math.round(weightedDenom),
    weightedMeanSeconds: weightedDenom > 0 ? Math.round(weightedSum / weightedDenom) : null,
    weightedTotalPersonMinutes: Math.round(weightedSum / 60),
  };
}

/** Eligibility check for work-from-home demand suppression (`purpose`: 1 = work, 2 = education). */
export function isEligibleForWfh(
  purpose: number,
  filter: "work" | "work_and_education" = "work",
): boolean {
  if (filter === "work_and_education") return purpose === 1 || purpose === 2;
  return purpose === 1;
}

/**
 * Deterministic seeded person selector for work-from-home demand suppression.
 * Uses SplitMix32 over `(seed, person)` so the exact same residents stay home regardless of trip
 * ordering, and increasing `fraction` is strictly monotonic (nested subsets).
 */
export function isPersonSelectedForWfh(person: number, seed: number, fraction: number): boolean {
  if (fraction <= 0) return false;
  if (fraction >= 1) return true;
  let z = (person ^ Math.imul(seed | 0, 0x9e3779b1)) >>> 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
  z = (z ^ (z >>> 16)) >>> 0;
  return z / 0x1_0000_0000 < fraction;
}
