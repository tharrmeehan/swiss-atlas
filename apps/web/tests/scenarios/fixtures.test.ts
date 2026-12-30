/**
 * Mandatory numerical verification suite for Scenario Lab Checkpoint 2 (Section 10 · Fixtures A–D
 * and regression cases).
 *
 * Uses strictly synthetic fixture IDs (separate from Swiss operational data) on a normal local
 * weekday (`2027-01-12`) plus DST transition days (`2027-03-28`, `2027-10-31`).
 */
import { describe, expect, it } from "vitest";
import type { Route } from "../../src/features/mobility/data/timetable";
import { ServiceCalendar } from "../../src/features/mobility/engine/time";
import {
  buildResourceDeltas,
  createRunGuard,
  reconcileHouseholds,
  verifyCarLedgerConsistency,
  verifySingleActiveState,
  type HouseholdCar,
  type MemberTourRequest,
} from "../../src/features/scenarios/engine/households";
import type { PilotBaseline, PilotDemand } from "../../src/features/scenarios/engine/pilot";
import { runScenario } from "../../src/features/scenarios/engine/replan";
import {
  blockingClosureAt,
  buildRoadEdgeDeltas,
  buildRoadGraph,
  evaluateCarTour,
  routeDirectedRoad,
  type TimedClosure,
} from "../../src/features/scenarios/engine/roads";
import {
  formatTripInstanceId,
  parseScenarioJson,
  PLANNER_VERSION,
  validateScenario,
  type BaselineContext,
  type ScenarioDefinition,
} from "../../src/features/scenarios/engine/schema";
import {
  applyDelayToCalls,
  searchConnections,
  type IndexedCall,
  type IndexedTrip,
  type PilotStopIndex,
} from "../../src/features/scenarios/engine/transit";

const ROUTE_S: Route = {
  id: "fixture-s",
  name: "S1",
  category: "S",
  type: 109,
  agency: 0,
  onRequest: false,
};

function makeNamedRoute(name: string): Route {
  return { ...ROUTE_S, id: `fixture-${name}`, name };
}

function makeFixtureIndex(
  serviceDate: string,
  calendar: ServiceCalendar,
  tripSpecs: readonly {
    trip: number;
    routeName: string;
    headsign: string;
    calls: readonly {
      position: number;
      stopNumber: number;
      stopName: string;
      arrivalMin: number;
      departureMin: number;
    }[];
  }[],
): PilotStopIndex {
  const feedVersion = "fixture-v1";
  const day = calendar.dayIndex(serviceDate)!;
  const originMs = calendar.origin(day);
  const stopNumbers = new Set<number>();
  const trips: IndexedTrip[] = [];
  const byInstanceId = new Map<string, IndexedTrip>();
  const byStop = new Map<number, { trip: IndexedTrip; callIndex: number }[]>();

  for (const spec of tripSpecs) {
    const calls: IndexedCall[] = spec.calls.map((c) => {
      stopNumbers.add(c.stopNumber);
      return {
        position: c.position,
        stop: c.stopNumber,
        stopNumber: c.stopNumber,
        stopName: c.stopName,
        platform: "1",
        arrivalMs: originMs + c.arrivalMin * 60_000,
        departureMs: originMs + c.departureMin * 60_000,
        boarding: true,
        alighting: true,
      };
    });
    const tripInstanceId = formatTripInstanceId(feedVersion, "rail", spec.trip, serviceDate);
    const indexed: IndexedTrip = {
      trip: spec.trip,
      day,
      serviceDate,
      tripInstanceId,
      route: makeNamedRoute(spec.routeName),
      agency: "Fixture Rail",
      headsign: spec.headsign,
      trainNumber: spec.trip,
      calls,
    };
    trips.push(indexed);
    byInstanceId.set(tripInstanceId, indexed);
    calls.forEach((call, callIndex) => {
      let list = byStop.get(call.stopNumber);
      if (!list) {
        list = [];
        byStop.set(call.stopNumber, list);
      }
      list.push({ trip: indexed, callIndex });
    });
  }
  for (const list of byStop.values()) {
    list.sort(
      (a, b) =>
        a.trip.calls[a.callIndex]!.departureMs - b.trip.calls[b.callIndex]!.departureMs ||
        a.trip.trip - b.trip.trip,
    );
  }
  return { feedVersion, serviceDate, serviceDay: day, stopNumbers, trips, byInstanceId, byStop };
}

function makeBaseline(
  index: PilotStopIndex,
  demands: readonly PilotDemand[],
  searchOpts: {
    walkAccessSeconds?: number;
    walkEgressSeconds?: number;
    minTransferSeconds?: number;
    earliestOffsetSeconds?: number;
    latestOffsetSeconds?: number;
    departurePolicy?: "advance_retime" | "fixed_home_departure";
  } = {},
): PilotBaseline {
  const earliestOff = searchOpts.earliestOffsetSeconds ?? 0;
  const latestOff = searchOpts.latestOffsetSeconds ?? 90 * 60;
  const assignments = demands.map((demand) => {
    const res = searchConnections(index, {
      originStop: demand.originStop,
      destinationStop: demand.destinationStop,
      plannedDepartureMs: demand.plannedDepartureMs,
      earliestDepartureMs: demand.plannedDepartureMs + earliestOff * 1000,
      latestDepartureMs: demand.plannedDepartureMs + latestOff * 1000,
      latestArrivalMs: demand.latestArrivalMs,
      minTransferSeconds: searchOpts.minTransferSeconds ?? 240,
      walkAccessSeconds: searchOpts.walkAccessSeconds ?? 300,
      walkEgressSeconds: searchOpts.walkEgressSeconds ?? 300,
      departurePolicy: searchOpts.departurePolicy ?? "advance_retime",
    });
    return {
      demand,
      itinerary: res.best,
      rejected: res.rejected,
      coverage: res.coverage,
    };
  });

  const baselineId = "fixture-weekday-v1";
  const context: BaselineContext = {
    baselineId,
    feedVersion: index.feedVersion,
    populationBuildId: "fixture-pop-v1",
    pilotScope: "fixture-corridor",
    firstDate: "2027-01-01",
    lastDate: "2027-12-31",
    plannerVersion: PLANNER_VERSION,
    validTripInstanceIds: new Set(index.byInstanceId.keys()),
  };

  return {
    baselineId,
    scope: "fixture-corridor",
    serviceDate: index.serviceDate,
    serviceDay: index.serviceDay,
    feedVersion: index.feedVersion,
    populationBuildId: "fixture-pop-v1",
    context,
    index,
    demands,
    assignments,
    services: [],
    suggestedService: null,
    buildMs: 0,
  };
}

function makeDemand(
  calendar: ServiceCalendar,
  serviceDate: string,
  spec: {
    demandId: string;
    person: number;
    weight?: number;
    originStop: number;
    originName: string;
    destinationStop: number;
    destinationName: string;
    plannedDepartureMin: number;
    latestArrivalMin?: number | null;
  },
): PilotDemand {
  const day = calendar.dayIndex(serviceDate)!;
  const originMs = calendar.origin(day);
  return {
    demandId: spec.demandId,
    person: spec.person,
    sampledRow: spec.person,
    tripIndex: 0,
    purpose: 1,
    weight: spec.weight ?? 1,
    originBfs: spec.originStop,
    originName: spec.originName,
    originStop: spec.originStop,
    destinationBfs: spec.destinationStop,
    destinationName: spec.destinationName,
    destinationStop: spec.destinationStop,
    plannedDepartureMin: spec.plannedDepartureMin,
    plannedArrivalMin: spec.plannedDepartureMin + 45,
    plannedDepartureMs: originMs + spec.plannedDepartureMin * 60_000,
    plannedArrivalMs: originMs + (spec.plannedDepartureMin + 45) * 60_000,
    latestArrivalMs:
      spec.latestArrivalMin != null ? originMs + spec.latestArrivalMin * 60_000 : null,
  };
}

// =================================================================================================
// Fixture A: A five-minute delay causes a twenty-minute arrival shift (WP 05 · Section 10A)
// =================================================================================================

describe("Fixture A: five-minute delay causes twenty-minute arrival shift", () => {
  const calendar = new ServiceCalendar("Europe/Zurich", "2027-01-01", "2027-12-31");
  const date = "2027-01-12";
  const day = calendar.dayIndex(date)!;
  const midnight = calendar.origin(day);

  const buildFixtureA = () => {
    const index = makeFixtureIndex(date, calendar, [
      {
        trip: 1,
        routeName: "T1",
        headsign: "B",
        calls: [
          { position: 0, stopNumber: 100, stopName: "A", arrivalMin: 470, departureMin: 470 }, // 07:50
          { position: 1, stopNumber: 200, stopName: "B", arrivalMin: 482, departureMin: 482 }, // 08:02
        ],
      },
      {
        trip: 3,
        routeName: "T3",
        headsign: "C",
        calls: [
          { position: 0, stopNumber: 200, stopName: "B", arrivalMin: 488, departureMin: 488 }, // 08:08
          { position: 1, stopNumber: 300, stopName: "C", arrivalMin: 500, departureMin: 500 }, // 08:20
        ],
      },
      {
        trip: 4,
        routeName: "T4",
        headsign: "C",
        calls: [
          { position: 0, stopNumber: 200, stopName: "B", arrivalMin: 508, departureMin: 508 }, // 08:28
          { position: 1, stopNumber: 300, stopName: "C", arrivalMin: 520, departureMin: 520 }, // 08:40
        ],
      },
    ]);

    const demand = makeDemand(calendar, date, {
      demandId: "fixtureA:1:0",
      person: 1,
      originStop: 100,
      originName: "A",
      destinationStop: 300,
      destinationName: "C",
      plannedDepartureMin: 460, // 07:40
    });

    const opts = {
      walkAccessSeconds: 360, // 6 min
      walkEgressSeconds: 300, // 5 min
      minTransferSeconds: 240, // 4 min total min interchange (3 min platform walk + 1 min)
      earliestOffsetSeconds: 0,
      latestOffsetSeconds: 60 * 60,
      departurePolicy: "fixed_home_departure" as const,
    };
    const baseline = makeBaseline(index, [demand], opts);
    const t1Id = formatTripInstanceId("fixture-v1", "rail", 1, date);
    const t3Id = formatTripInstanceId("fixture-v1", "rail", 3, date);
    const t4Id = formatTripInstanceId("fixture-v1", "rail", 4, date);
    return { baseline, opts, t1Id, t3Id, t4Id };
  };

  it("matches baseline (08:25, 45 min, 2 min slack) and +5 min delay (+20 min arrival, 65 min elapsed)", () => {
    const { baseline, opts, t1Id, t3Id, t4Id } = buildFixtureA();
    const basePlan = baseline.assignments[0]!.itinerary!;
    expect(basePlan.arrivalMs).toBe(midnight + 505 * 60_000); // 08:25
    expect(basePlan.elapsedSeconds).toBe(45 * 60);
    expect(basePlan.transferMarginSeconds).toBe(120); // ready 08:06, T3 at 08:08 -> 2 min slack
    expect(basePlan.legs.map((l) => l.tripInstanceId)).toEqual([t1Id, t3Id]);

    const res = runScenario(
      baseline,
      {
        schemaVersion: 1,
        baselineId: baseline.baselineId,
        serviceDate: date,
        timeZone: "Europe/Zurich",
        noticePolicy: "advance",
        seed: 42,
        interventions: [
          {
            id: "delay-t1-5m",
            kind: "delay_trip",
            tripInstanceId: t1Id,
            fromStopSequence: 0,
            delaySeconds: 300,
          },
        ],
      },
      opts,
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const out = res.outcomes[0]!;
    expect(out.partition).toBe("completed_both");
    expect(out.directlyExposed).toBe(true);
    expect(out.changed).toBe(true);
    expect(out.scenario!.legs.map((l) => l.tripInstanceId)).toEqual([t1Id, t4Id]);
    expect(out.scenario!.arrivalMs).toBe(midnight + 525 * 60_000); // 08:45
    expect(out.scenario!.elapsedSeconds).toBe(65 * 60);
    expect(out.arrivalDeltaSeconds).toBe(20 * 60);
    expect(out.elapsedDeltaSeconds).toBe(20 * 60);
    expect(out.transfer.status).toBe("missed_transfer");
    expect(out.transfer.originalMarginSeconds).toBe(120);
    expect(out.transfer.revisedMarginSeconds).toBe(-180); // missed by 3 min
    expect(res.metrics.missedBaselineTransfers).toBe(1);
    expect(res.metrics.canceledBaselineTransfers).toBe(0);

    // Rider moves cleanly from T3 to T4 with zero duplicate boardings.
    const dT1 = res.serviceDeltas.find((s) => s.tripInstanceId === t1Id);
    const dT3 = res.serviceDeltas.find((s) => s.tripInstanceId === t3Id);
    const dT4 = res.serviceDeltas.find((s) => s.tripInstanceId === t4Id);
    expect(dT1?.baselineBoardings).toBe(1);
    expect(dT1?.scenarioBoardings).toBe(1);
    expect(dT1?.delayedSeconds).toBe(300);
    expect(dT3?.baselineBoardings).toBe(1);
    expect(dT3?.scenarioBoardings).toBe(0);
    expect(dT3?.deltaBoardings).toBe(-1);
    expect(dT4?.baselineBoardings).toBe(0);
    expect(dT4?.scenarioBoardings).toBe(1);
    expect(dT4?.deltaBoardings).toBe(1);

    // Frozen baseline must remain untouched.
    expect(baseline.index.byInstanceId.get(t1Id)!.calls[1]!.arrivalMs).toBe(
      midnight + 482 * 60_000,
    );
  });

  it("keeps T3 feasible at exact 2-minute delay equality and misses it at 3-minute delay", () => {
    const { baseline, opts, t1Id, t3Id, t4Id } = buildFixtureA();

    // +2 min: T1 arrives 08:04, ready 08:08 === T3 08:08 -> feasible at equality!
    const twoMin = runScenario(
      baseline,
      {
        schemaVersion: 1,
        baselineId: baseline.baselineId,
        serviceDate: date,
        timeZone: "Europe/Zurich",
        noticePolicy: "advance",
        seed: 42,
        interventions: [
          {
            id: "delay-2m",
            kind: "delay_trip",
            tripInstanceId: t1Id,
            fromStopSequence: 0,
            delaySeconds: 120,
          },
        ],
      },
      opts,
    );
    expect(twoMin.ok).toBe(true);
    if (!twoMin.ok) return;
    expect(twoMin.outcomes[0]!.scenario!.legs.map((l) => l.tripInstanceId)).toEqual([t1Id, t3Id]);
    expect(twoMin.outcomes[0]!.scenario!.arrivalMs).toBe(midnight + 505 * 60_000);
    expect(twoMin.outcomes[0]!.arrivalDeltaSeconds).toBe(0);
    expect(twoMin.outcomes[0]!.transfer.status).toBe("preserved");
    expect(twoMin.outcomes[0]!.transfer.revisedMarginSeconds).toBe(0);
    expect(twoMin.metrics.missedBaselineTransfers).toBe(0);

    // +3 min: T1 arrives 08:05, ready 08:09 > T3 08:08 -> missed by 1 min!
    const threeMin = runScenario(
      baseline,
      {
        schemaVersion: 1,
        baselineId: baseline.baselineId,
        serviceDate: date,
        timeZone: "Europe/Zurich",
        noticePolicy: "advance",
        seed: 42,
        interventions: [
          {
            id: "delay-3m",
            kind: "delay_trip",
            tripInstanceId: t1Id,
            fromStopSequence: 0,
            delaySeconds: 180,
          },
        ],
      },
      opts,
    );
    expect(threeMin.ok).toBe(true);
    if (!threeMin.ok) return;
    expect(threeMin.outcomes[0]!.scenario!.legs.map((l) => l.tripInstanceId)).toEqual([t1Id, t4Id]);
    expect(threeMin.outcomes[0]!.arrivalDeltaSeconds).toBe(20 * 60);
    expect(threeMin.outcomes[0]!.transfer.status).toBe("missed_transfer");
    expect(threeMin.outcomes[0]!.transfer.revisedMarginSeconds).toBe(-60);
    expect(threeMin.metrics.missedBaselineTransfers).toBe(1);
  });

  it("supports intermediate departure hold (preserves arrival, extends dwell, shifts downstream) and newly feasible earlier arrivals", () => {
    const index = makeFixtureIndex(date, calendar, [
      {
        trip: 10,
        routeName: "T10",
        headsign: "B",
        calls: [
          { position: 0, stopNumber: 100, stopName: "A", arrivalMin: 470, departureMin: 470 }, // 07:50
          { position: 1, stopNumber: 200, stopName: "B", arrivalMin: 486, departureMin: 486 }, // 08:06
        ],
      },
      {
        trip: 20,
        routeName: "T20",
        headsign: "C",
        calls: [
          { position: 0, stopNumber: 150, stopName: "X", arrivalMin: 475, departureMin: 475 },
          { position: 1, stopNumber: 200, stopName: "B", arrivalMin: 487, departureMin: 488 }, // 08:07 arr / 08:08 dep
          { position: 2, stopNumber: 300, stopName: "C", arrivalMin: 500, departureMin: 500 }, // 08:20
        ],
      },
      {
        trip: 30,
        routeName: "T30",
        headsign: "C",
        calls: [
          { position: 0, stopNumber: 200, stopName: "B", arrivalMin: 515, departureMin: 515 }, // 08:35
          { position: 1, stopNumber: 300, stopName: "C", arrivalMin: 527, departureMin: 527 }, // 08:47
        ],
      },
    ]);
    const t20Id = formatTripInstanceId("fixture-v1", "rail", 20, date);

    // Hold T20 at stop sequence 1 (B) by +5 min: arrival at B stays 08:07, dep shifts 08:08 -> 08:13, C shifts 08:20 -> 08:25.
    const heldCalls = applyDelayToCalls(index.byInstanceId.get(t20Id)!.calls, {
      fromStopSequence: 1,
      delaySeconds: 300,
    });
    expect(heldCalls[0]!.departureMs).toBe(midnight + 475 * 60_000);
    expect(heldCalls[1]!.arrivalMs).toBe(midnight + 487 * 60_000); // preserved!
    expect(heldCalls[1]!.departureMs).toBe(midnight + 493 * 60_000); // extended dwell!
    expect(heldCalls[2]!.arrivalMs).toBe(midnight + 505 * 60_000); // shifted downstream!

    // Commuter arriving at B at 08:06 couldn't catch T20 (08:08 < 08:10) in baseline (had to take T30 arriving 08:52).
    // With T20 held +5 min at B (dep 08:13 >= 08:10), T20 becomes newly feasible -> arrives 08:30 (-22 min earlier!).
    const demand = makeDemand(calendar, date, {
      demandId: "fixtureA-gain:1:0",
      person: 9,
      originStop: 100,
      originName: "A",
      destinationStop: 300,
      destinationName: "C",
      plannedDepartureMin: 460,
    });
    const baseline = makeBaseline(index, [demand], {
      minTransferSeconds: 240,
      earliestOffsetSeconds: 0,
      latestOffsetSeconds: 60 * 60,
    });
    expect(baseline.assignments[0]!.itinerary!.legs[1]!.route.name).toBe("T30");

    const res = runScenario(
      baseline,
      {
        schemaVersion: 1,
        baselineId: baseline.baselineId,
        serviceDate: date,
        timeZone: "Europe/Zurich",
        noticePolicy: "advance",
        seed: 42,
        interventions: [
          {
            id: "hold-t20",
            kind: "delay_trip",
            tripInstanceId: t20Id,
            fromStopSequence: 1,
            delaySeconds: 300,
          },
        ],
      },
      { minTransferSeconds: 240, earliestOffsetSeconds: 0, latestOffsetSeconds: 60 * 60 },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.outcomes[0]!.indirectlyAffected).toBe(true);
    expect(res.outcomes[0]!.scenario!.legs[1]!.route.name).toBe("T20");
    expect(res.outcomes[0]!.arrivalDeltaSeconds).toBe(-22 * 60);
    expect(res.metrics.arrivalDelta.savedCount).toBe(1);
    expect(res.metrics.arrivalDelta.savedPersonMinutes).toBe(22);
    expect(res.metrics.arrivalDelta.positiveDelayPersonMinutes).toBe(0);
  });
});

// =================================================================================================
// Fixture B: Cancellation, denominator integrity & truncated search (WP 08 · Section 10B)
// =================================================================================================

describe("Fixture B: cancellation, denominator integrity and bounded-search unresolved accounting", () => {
  const calendar = new ServiceCalendar("Europe/Zurich", "2027-01-01", "2027-12-31");
  const date = "2027-01-12";

  const buildFixtureB = () => {
    const index = makeFixtureIndex(date, calendar, [
      {
        trip: 3,
        routeName: "T3",
        headsign: "C",
        calls: [
          { position: 0, stopNumber: 200, stopName: "B", arrivalMin: 488, departureMin: 488 }, // 08:08
          { position: 1, stopNumber: 300, stopName: "C", arrivalMin: 500, departureMin: 500 }, // 08:20
        ],
      },
      {
        trip: 4,
        routeName: "T4",
        headsign: "C",
        calls: [
          { position: 0, stopNumber: 200, stopName: "B", arrivalMin: 508, departureMin: 508 }, // 08:28
          { position: 1, stopNumber: 300, stopName: "C", arrivalMin: 520, departureMin: 520 }, // 08:40
        ],
      },
      {
        trip: 5,
        routeName: "T5",
        headsign: "Z",
        calls: [
          { position: 0, stopNumber: 400, stopName: "Y", arrivalMin: 490, departureMin: 490 },
          { position: 1, stopNumber: 500, stopName: "Z", arrivalMin: 505, departureMin: 505 },
        ],
      },
    ]);

    const demands = [
      // Person A: takes T3 (arr 08:25), can take T4 (arr 08:45, +20 min)
      makeDemand(calendar, date, {
        demandId: "fixtureB:A:0",
        person: 1,
        weight: 50,
        originStop: 200,
        originName: "B",
        destinationStop: 300,
        destinationName: "C",
        plannedDepartureMin: 480,
        latestArrivalMin: 540,
      }),
      // Person B: takes T3 (arr 08:25), hard cutoff 08:30 -> T4 arrives 08:45 (rejected)
      makeDemand(calendar, date, {
        demandId: "fixtureB:B:0",
        person: 2,
        weight: 40,
        originStop: 200,
        originName: "B",
        destinationStop: 300,
        destinationName: "C",
        plannedDepartureMin: 480,
        latestArrivalMin: 510,
      }),
      // Person C: unaffected route T5
      makeDemand(calendar, date, {
        demandId: "fixtureB:C:0",
        person: 3,
        weight: 30,
        originStop: 400,
        originName: "Y",
        destinationStop: 500,
        destinationName: "Z",
        plannedDepartureMin: 480,
      }),
    ];

    const baseline = makeBaseline(index, demands, {
      earliestOffsetSeconds: 0,
      latestOffsetSeconds: 60 * 60,
    });
    const t3Id = formatTripInstanceId("fixture-v1", "rail", 3, date);
    const t4Id = formatTripInstanceId("fixture-v1", "rail", 4, date);
    return { baseline, t3Id, t4Id };
  };

  it("reconciles exhaustive cancellation metrics, denominators, boardings and mode transitions", () => {
    const { baseline, t3Id, t4Id } = buildFixtureB();
    const res = runScenario(
      baseline,
      {
        schemaVersion: 1,
        baselineId: baseline.baselineId,
        serviceDate: date,
        timeZone: "Europe/Zurich",
        noticePolicy: "advance",
        seed: 42,
        interventions: [{ id: "cancel-t3", kind: "cancel_trip", tripInstanceId: t3Id }],
      },
      { earliestOffsetSeconds: 0, latestOffsetSeconds: 60 * 60 },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const m = res.metrics;
    expect(m.totalDemands).toBe(3);
    expect(m.totalBaselineCompletions).toBe(3);
    expect(m.totalScenarioCompletions).toBe(2);
    expect(m.completedBoth).toBe(2);
    expect(m.completedChanged).toBe(1);
    expect(m.completedUnchanged).toBe(1);
    expect(m.lostCompletion).toBe(1);
    expect(m.gainedCompletion).toBe(0);
    expect(m.incompleteBoth).toBe(0);
    expect(m.removedDemand).toBe(0);
    expect(m.unresolved).toBe(0);
    expect(
      m.completedBoth +
        m.lostCompletion +
        m.gainedCompletion +
        m.incompleteBoth +
        m.removedDemand +
        m.unresolved,
    ).toBe(m.totalDemands);
    expect(m.changedPeople).toBe(2);

    // Arrival delta denominator is strictly paired completions (2: +20 min and 0 min -> mean +10 min).
    expect(m.arrivalDelta.count).toBe(2);
    expect(m.arrivalDelta.meanSeconds).toBe(600);
    expect(m.arrivalDelta.totalPersonMinutes).toBe(20);
    expect(m.arrivalDelta.positiveDelayPersonMinutes).toBe(20);
    expect(m.arrivalDelta.savedPersonMinutes).toBe(0);
    expect(m.arrivalDelta.weightedDenominator).toBe(80); // A(50) + C(30), B excluded!

    // Boardings: T3 drops 2 -> 0, T4 rises 0 -> 1.
    const dT3 = res.serviceDeltas.find((s) => s.tripInstanceId === t3Id)!;
    const dT4 = res.serviceDeltas.find((s) => s.tripInstanceId === t4Id)!;
    expect(dT3.baselineBoardings).toBe(2);
    expect(dT3.scenarioBoardings).toBe(0);
    expect(dT3.deltaBoardings).toBe(-2);
    expect(dT4.baselineBoardings).toBe(0);
    expect(dT4.scenarioBoardings).toBe(1);
    expect(dT4.deltaBoardings).toBe(1);

    // Primary mode transitions: rail -> rail (2), rail -> none (1).
    expect(m.modeTransitions).toEqual([
      { fromMode: "rail", toMode: "none", count: 1, weightedPeople: 40 },
      { fromMode: "rail", toMode: "rail", count: 2, weightedPeople: 80 },
    ]);
  });

  it("classifies deliberately truncated search for B as unresolved rather than confirmed loss", () => {
    const { baseline, t3Id } = buildFixtureB();
    const res = runScenario(
      baseline,
      {
        schemaVersion: 1,
        baselineId: baseline.baselineId,
        serviceDate: date,
        timeZone: "Europe/Zurich",
        noticePolicy: "advance",
        seed: 42,
        interventions: [{ id: "cancel-t3", kind: "cancel_trip", tripInstanceId: t3Id }],
      },
      {
        earliestOffsetSeconds: 0,
        latestOffsetSeconds: 60 * 60,
        // Truncate B's candidate search after checking only the canceled T3 (never checks T4).
        maxCandidatesByDemandId: new Map([["fixtureB:B:0", 1]]),
      },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.solverCoverage).toBe("bounded_alternatives");
    expect(res.metrics.unresolved).toBe(1);
    expect(res.metrics.lostCompletion).toBe(0);
    expect(res.metrics.completedBoth).toBe(2);
    const bOutcome = res.outcomes.find((o) => o.demand.demandId === "fixtureB:B:0")!;
    expect(bOutcome.partition).toBe("unresolved");
    expect(bOutcome.coverage).toBe("bounded_alternatives");
    expect(bOutcome.arrivalDeltaSeconds).toBeNull();
  });
});

// =================================================================================================
// Fixture C: Directed timed road closure (WP 06 · Section 10C)
// =================================================================================================

describe("Fixture C: directed timed road closure [08:00, 08:30)", () => {
  const graph = buildRoadGraph("fixture-road-v1", [
    {
      edgeKey: "E:EB",
      fromNode: "W",
      toNode: "E",
      travelSeconds: 12 * 60, // 12 min
      distanceMetres: 10_000,
      name: "Corridor Road",
      directionLabel: "eastbound",
      reverseEdgeKey: "E:WB",
      geometry: [
        [8.25, 47.45],
        [8.35, 47.45],
      ],
    },
    {
      edgeKey: "E:WB",
      fromNode: "E",
      toNode: "W",
      travelSeconds: 12 * 60,
      distanceMetres: 10_000,
      name: "Corridor Road",
      directionLabel: "westbound",
      reverseEdgeKey: "E:EB",
      geometry: [
        [8.35, 47.45],
        [8.25, 47.45],
      ],
    },
    {
      edgeKey: "D1:EB",
      fromNode: "W",
      toNode: "N",
      travelSeconds: 10 * 60,
      distanceMetres: 8_000,
      name: "North Bypass West",
      directionLabel: "eastbound",
    },
    {
      edgeKey: "D2:EB",
      fromNode: "N",
      toNode: "E",
      travelSeconds: 9 * 60,
      distanceMetres: 7_500,
      name: "North Bypass East",
      directionLabel: "eastbound",
    },
  ]);

  const closure: TimedClosure = {
    id: "close-e-eb",
    edgeKey: "E:EB",
    startSeconds: 8 * 3600, // 08:00:00 inclusive
    endSeconds: 8 * 3600 + 30 * 60, // 08:30:00 exclusive
  };

  it("enforces half-open [08:00, 08:30) boundary, +7 min detour, reverse preservation and immutability", () => {
    const baseline = routeDirectedRoad(graph, "W", "E", 8 * 3600, []);
    const baselineSnapshot = JSON.stringify(baseline.route);
    expect(baseline.route!.elapsedSeconds).toBe(12 * 60);
    expect(baseline.route!.edgeKeys).toEqual(["E:EB"]);

    // 07:59:59 -> eligible (finishes traversal even though exit is 08:11:59)
    expect(blockingClosureAt("E:EB", 8 * 3600 - 1, [closure])).toBeNull();
    const justBefore = routeDirectedRoad(graph, "W", "E", 8 * 3600 - 1, [closure]);
    expect(justBefore.route!.edgeKeys).toEqual(["E:EB"]);
    expect(justBefore.route!.elapsedSeconds).toBe(12 * 60);

    // 08:30:00 -> eligible
    expect(blockingClosureAt("E:EB", 8 * 3600 + 30 * 60, [closure])).toBeNull();
    const atReopen = routeDirectedRoad(graph, "W", "E", 8 * 3600 + 30 * 60, [closure]);
    expect(atReopen.route!.edgeKeys).toEqual(["E:EB"]);
    expect(atReopen.route!.elapsedSeconds).toBe(12 * 60);

    // 08:00:00 -> blocked on E:EB, takes 19-min detour (+7 min over 12-min baseline)
    const atStart = routeDirectedRoad(graph, "W", "E", 8 * 3600, [closure]);
    expect(atStart.route!.edgeKeys).toEqual(["D1:EB", "D2:EB"]);
    expect(atStart.route!.elapsedSeconds).toBe(19 * 60);
    expect(atStart.route!.elapsedSeconds - baseline.route!.elapsedSeconds).toBe(7 * 60);
    expect(atStart.blockedAttempts).toHaveLength(1);
    expect(atStart.blockedAttempts[0]!.edgeKey).toBe("E:EB");
    expect(atStart.blockedAttempts[0]!.entrySeconds).toBe(8 * 3600);

    // Reverse edge E:WB remains open during [08:00, 08:30)
    const reverse = routeDirectedRoad(graph, "E", "W", 8 * 3600 + 600, [closure]);
    expect(reverse.route!.edgeKeys).toEqual(["E:WB"]);
    expect(reverse.route!.elapsedSeconds).toBe(12 * 60);

    // Baseline path geometry and route untouched
    expect(JSON.stringify(baseline.route)).toBe(baselineSnapshot);

    // Unweighted edge entry deltas
    const edgeDeltas = buildRoadEdgeDeltas(graph, [baseline.route], [atStart.route], [closure]);
    expect(edgeDeltas.find((e) => e.edgeKey === "E:EB")!.deltaEntries).toBe(-1);
    expect(edgeDeltas.find((e) => e.edgeKey === "D1:EB")!.deltaEntries).toBe(1);
    expect(edgeDeltas.find((e) => e.edgeKey === "D2:EB")!.deltaEntries).toBe(1);
  });

  it("re-evaluates later encounters with E at revised entry times and respects wait-for-reopen policy", () => {
    // 3-leg tour: W -> E (07:40, open) -> W (07:55, open) -> E (planned 08:08, hits closure on 2nd EB encounter!)
    const tour = evaluateCarTour(
      graph,
      [
        {
          legId: "leg1",
          originNode: "W",
          destinationNode: "E",
          plannedDepartureSeconds: 7 * 3600 + 40 * 60,
        },
        {
          legId: "leg2",
          originNode: "E",
          destinationNode: "W",
          plannedDepartureSeconds: 7 * 3600 + 55 * 60,
        },
        {
          legId: "leg3",
          originNode: "W",
          destinationNode: "E",
          plannedDepartureSeconds: 8 * 3600 + 8 * 60,
        },
      ],
      [closure],
    );
    expect(tour.completed).toBe(true);
    expect(tour.legs[0]!.edgeKeys).toEqual(["E:EB"]); // 07:40 -> open
    expect(tour.legs[1]!.edgeKeys).toEqual(["E:WB"]); // 07:55 -> reverse open
    expect(tour.legs[2]!.edgeKeys).toEqual(["D1:EB", "D2:EB"]); // 08:08 -> 2nd encounter hits closure!
    expect(tour.legs[2]!.elapsedSeconds).toBe(19 * 60);

    // Waiting until reopen is off by default; when explicitly enabled at 08:25, waiting 5 min + 12 min (17 min) beats 19-min detour.
    const noWait = routeDirectedRoad(graph, "W", "E", 8 * 3600 + 25 * 60, [closure]);
    expect(noWait.route!.edgeKeys).toEqual(["D1:EB", "D2:EB"]);
    expect(noWait.route!.waitedForReopenSeconds).toBe(0);

    const withWait = routeDirectedRoad(graph, "W", "E", 8 * 3600 + 25 * 60, [closure], {
      allowWaitForReopen: true,
    });
    expect(withWait.route!.edgeKeys).toEqual(["E:EB"]);
    expect(withWait.route!.waitedForReopenSeconds).toBe(5 * 60);
    expect(withWait.route!.elapsedSeconds).toBe(17 * 60);
  });

  it("enforces turn restrictions when selecting detours", () => {
    const turnGraph = buildRoadGraph("turn-restricted", [
      {
        edgeKey: "IN",
        fromNode: "S",
        toNode: "J",
        travelSeconds: 60,
        distanceMetres: 500,
        name: "Approach",
        directionLabel: "eastbound",
        // Turn onto SHORT is forbidden; only LONG is allowed.
        allowedNext: [{ edgeKey: "LONG", turnPenaltySeconds: 30 }],
      },
      {
        edgeKey: "SHORT",
        fromNode: "J",
        toNode: "T",
        travelSeconds: 120,
        distanceMetres: 1000,
        name: "Restricted Left",
        directionLabel: "northbound",
      },
      {
        edgeKey: "LONG",
        fromNode: "J",
        toNode: "T",
        travelSeconds: 300,
        distanceMetres: 2500,
        name: "Legal Right",
        directionLabel: "eastbound",
      },
    ]);
    const res = routeDirectedRoad(turnGraph, "S", "T", 8 * 3600, []);
    expect(res.route!.edgeKeys).toEqual(["IN", "LONG"]);
    expect(res.route!.elapsedSeconds).toBe(60 + 30 + 300);
  });
});

// =================================================================================================
// Fixture D: Household car reconciliation, rollback & replay regressions (WP 07 · Section 10D)
// =================================================================================================

describe("Fixture D: household resource reconciliation, transactional rollback and regressions", () => {
  const cars: readonly HouseholdCar[] = [
    { carId: "CAR-1", householdId: "HH-1", homeZone: "Mägenwil" },
  ];

  it("resolves two household members competing for one car without double-booking", () => {
    const baseTours: readonly MemberTourRequest[] = [
      {
        householdId: "HH-1",
        personId: 101,
        tourId: "t1",
        coverage: "exhaustive_within_horizon",
        candidates: [
          {
            planId: "p1-rail",
            mode: "rail",
            startMs: 7 * 3600_000,
            endMs: 17 * 3600_000,
            originZone: "Mägenwil",
            destinationZone: "Zürich",
            score: 10,
          },
          {
            planId: "p1-car",
            mode: "car",
            startMs: 7 * 3600_000,
            endMs: 17 * 3600_000,
            originZone: "Mägenwil",
            destinationZone: "Zürich",
            returnZone: "Mägenwil",
            requiresCar: true,
            score: 20,
          },
        ],
      },
      {
        householdId: "HH-1",
        personId: 102,
        tourId: "t1",
        coverage: "exhaustive_within_horizon",
        candidates: [
          {
            planId: "p2-car",
            mode: "car",
            startMs: 8 * 3600_000,
            endMs: 16 * 3600_000,
            originZone: "Mägenwil",
            destinationZone: "Baden",
            returnZone: "Mägenwil",
            requiresCar: true,
            score: 15,
          },
          {
            planId: "p2-rail-alt",
            mode: "rail",
            startMs: 8 * 3600_000,
            endMs: 16 * 3600_000 + 15 * 60_000,
            originZone: "Mägenwil",
            destinationZone: "Baden",
            score: 30,
          },
        ],
      },
    ];

    const baseline = reconcileHouseholds(cars, baseTours);
    expect(baseline.outcomes[0]!.selectedPlan!.planId).toBe("p1-rail");
    expect(baseline.outcomes[1]!.selectedPlan!.planId).toBe("p2-car");
    expect(verifyCarLedgerConsistency(cars, baseline.reservations)).toEqual([]);

    // After rail cancellation for P1, P1 takes CAR-1; P2 cannot overlap CAR-1 and falls back to p2-rail-alt.
    const scenarioTours: readonly MemberTourRequest[] = [
      {
        ...baseTours[0]!,
        candidates: baseTours[0]!.candidates.filter((c) => c.planId !== "p1-rail"),
      },
      baseTours[1]!,
    ];
    const scenario = reconcileHouseholds(cars, scenarioTours);
    expect(scenario.outcomes[0]!.selectedPlan!.planId).toBe("p1-car");
    expect(scenario.outcomes[1]!.selectedPlan!.planId).toBe("p2-rail-alt");
    expect(scenario.outcomes[1]!.conflicts[0]!.reason).toBe("car_overlap");
    expect(scenario.outcomes[1]!.conflicts[0]!.conflictingPersonId).toBe(101);
    expect(verifyCarLedgerConsistency(cars, scenario.reservations)).toEqual([]);
    expect(verifySingleActiveState(scenario.outcomes)).toEqual([]);

    const deltas = buildResourceDeltas(cars, baseline, scenario);
    expect(deltas).toHaveLength(1);
    expect(deltas[0]!.changed).toBe(true);
    expect(deltas[0]!.baselineReservations[0]!.personId).toBe(102);
    expect(deltas[0]!.scenarioReservations[0]!.personId).toBe(101);

    // When P2 has NO non-car alternative, P2 gets explicit infeasible (never double-books CAR-1).
    const strandedScenario = reconcileHouseholds(cars, [
      scenarioTours[0]!,
      {
        ...baseTours[1]!,
        candidates: baseTours[1]!.candidates.filter((c) => c.planId === "p2-car"),
      },
    ]);
    expect(strandedScenario.outcomes[1]!.status).toBe("infeasible");
    expect(strandedScenario.outcomes[1]!.selectedPlan).toBeNull();
    expect(verifyCarLedgerConsistency(cars, strandedScenario.reservations)).toEqual([]);
  });

  it("rejects an outward car trip missing its required return and rolls back failed tours cleanly", () => {
    const res = reconcileHouseholds(cars, [
      {
        householdId: "HH-1",
        personId: 101,
        tourId: "broken-outward",
        coverage: "exhaustive_within_horizon",
        candidates: [
          {
            planId: "p1-oneway-car",
            mode: "car",
            startMs: 7 * 3600_000,
            endMs: 8 * 3600_000,
            originZone: "Mägenwil",
            destinationZone: "Zürich",
            returnZone: "Zürich", // does NOT return CAR-1 to Mägenwil!
            requiresCar: true,
            requiresReturnToHome: true,
            score: 5,
          },
          {
            planId: "p1-failing-tour-car",
            mode: "car",
            startMs: 7 * 3600_000,
            endMs: 17 * 3600_000,
            originZone: "Mägenwil",
            destinationZone: "Zürich",
            returnZone: "Mägenwil",
            requiresCar: true,
            allLegsFeasible: false, // mid-tour failure -> must roll back cleanly
            score: 10,
          },
        ],
      },
      {
        householdId: "HH-1",
        personId: 102,
        tourId: "valid-tour",
        coverage: "exhaustive_within_horizon",
        candidates: [
          {
            planId: "p2-car",
            mode: "car",
            startMs: 8 * 3600_000,
            endMs: 16 * 3600_000,
            originZone: "Mägenwil",
            destinationZone: "Baden",
            returnZone: "Mägenwil",
            requiresCar: true,
            score: 15,
          },
        ],
      },
    ]);

    expect(res.outcomes[0]!.status).toBe("infeasible");
    expect(res.outcomes[0]!.conflicts.map((c) => c.reason)).toEqual([
      "missing_return_to_home",
      "tour_leg_failed_rollback",
    ]);
    // Zero leaked reservations from P1 -> P2 cleanly reserves CAR-1!
    expect(res.outcomes[1]!.status).toBe("committed");
    expect(res.outcomes[1]!.reservation!.carId).toBe("CAR-1");
    expect(verifyCarLedgerConsistency(cars, res.reservations)).toEqual([]);
  });

  it("handles overnight spillover, DST spring-forward/fall-back and repeated stop IDs accurately", () => {
    const calendar = new ServiceCalendar("Europe/Zurich", "2027-01-01", "2027-12-31");

    // 1. Overnight spillover: 23:50 (1430 min) delayed +20 min -> 00:10 next calendar day, transfers to 00:25 night train.
    const nightDate = "2027-01-12";
    const nightIndex = makeFixtureIndex(nightDate, calendar, [
      {
        trip: 901,
        routeName: "SN1",
        headsign: "B",
        calls: [
          { position: 0, stopNumber: 100, stopName: "A", arrivalMin: 1430, departureMin: 1430 }, // 23:50
          { position: 1, stopNumber: 200, stopName: "B", arrivalMin: 1442, departureMin: 1442 }, // 00:02
        ],
      },
      {
        trip: 902,
        routeName: "SN2",
        headsign: "C",
        calls: [
          { position: 0, stopNumber: 200, stopName: "B", arrivalMin: 1450, departureMin: 1450 }, // 00:10
          { position: 1, stopNumber: 300, stopName: "C", arrivalMin: 1465, departureMin: 1465 }, // 00:25
        ],
      },
      {
        trip: 903,
        routeName: "SN3",
        headsign: "C",
        calls: [
          { position: 0, stopNumber: 200, stopName: "B", arrivalMin: 1470, departureMin: 1470 }, // 00:30
          { position: 1, stopNumber: 300, stopName: "C", arrivalMin: 1485, departureMin: 1485 }, // 00:45
        ],
      },
    ]);
    const nightDemand = makeDemand(calendar, nightDate, {
      demandId: "night:1:0",
      person: 50,
      originStop: 100,
      originName: "A",
      destinationStop: 300,
      destinationName: "C",
      plannedDepartureMin: 1420,
    });
    const nightBase = makeBaseline(nightIndex, [nightDemand], {
      earliestOffsetSeconds: 0,
      latestOffsetSeconds: 60 * 60,
    });
    expect(nightBase.assignments[0]!.itinerary!.legs[1]!.route.name).toBe("SN2");
    const sn1Id = formatTripInstanceId("fixture-v1", "rail", 901, nightDate);
    const nightDelayed = runScenario(
      nightBase,
      {
        schemaVersion: 1,
        baselineId: nightBase.baselineId,
        serviceDate: nightDate,
        timeZone: "Europe/Zurich",
        noticePolicy: "advance",
        seed: 7,
        interventions: [
          {
            id: "d1",
            kind: "delay_trip",
            tripInstanceId: sn1Id,
            fromStopSequence: 0,
            delaySeconds: 1200,
          },
        ],
      },
      { earliestOffsetSeconds: 0, latestOffsetSeconds: 60 * 60 },
    );
    expect(nightDelayed.ok).toBe(true);
    if (!nightDelayed.ok) return;
    expect(nightDelayed.outcomes[0]!.scenario!.legs[1]!.route.name).toBe("SN3");
    expect(nightDelayed.outcomes[0]!.arrivalDeltaSeconds).toBe(20 * 60);

    // 2. DST spring-forward (2027-03-28) & fall-back (2027-10-31): exact elapsed delta preserved across clock change.
    for (const dstDate of ["2027-03-28", "2027-10-31"]) {
      const dstIndex = makeFixtureIndex(dstDate, calendar, [
        {
          trip: 501,
          routeName: "D1",
          headsign: "B",
          calls: [
            { position: 0, stopNumber: 100, stopName: "A", arrivalMin: 110, departureMin: 110 },
            { position: 1, stopNumber: 200, stopName: "B", arrivalMin: 140, departureMin: 140 },
          ],
        },
      ]);
      const d1Id = formatTripInstanceId("fixture-v1", "rail", 501, dstDate);
      const shifted = applyDelayToCalls(dstIndex.byInstanceId.get(d1Id)!.calls, {
        fromStopSequence: 0,
        delaySeconds: 600,
      });
      expect(shifted[1]!.arrivalMs - shifted[0]!.departureMs).toBe(30 * 60_000);
      expect(shifted[0]!.departureMs - dstIndex.byInstanceId.get(d1Id)!.calls[0]!.departureMs).toBe(
        600_000,
      );
    }

    // 3. Repeated stop IDs on a loop trip: A(0) -> B(1) -> C(2) -> B(3) -> D(4).
    const loopIndex = makeFixtureIndex(nightDate, calendar, [
      {
        trip: 777,
        routeName: "L1",
        headsign: "Loop",
        calls: [
          { position: 0, stopNumber: 100, stopName: "A", arrivalMin: 480, departureMin: 480 },
          { position: 1, stopNumber: 200, stopName: "B", arrivalMin: 490, departureMin: 491 },
          { position: 2, stopNumber: 300, stopName: "C", arrivalMin: 500, departureMin: 501 },
          { position: 3, stopNumber: 200, stopName: "B", arrivalMin: 510, departureMin: 511 },
          { position: 4, stopNumber: 400, stopName: "D", arrivalMin: 520, departureMin: 520 },
        ],
      },
    ]);
    const loopId = formatTripInstanceId("fixture-v1", "rail", 777, nightDate);
    const baseLoop = loopIndex.byInstanceId.get(loopId)!.calls;
    const heldAtSecondB = applyDelayToCalls(baseLoop, {
      fromStopSequence: 3,
      delaySeconds: 300,
    });
    // First visit to stop B (pos 1) untouched; second visit (pos 3) preserves arrival and shifts departure +5 min.
    expect(heldAtSecondB[1]!.arrivalMs).toBe(baseLoop[1]!.arrivalMs);
    expect(heldAtSecondB[1]!.departureMs).toBe(baseLoop[1]!.departureMs);
    expect(heldAtSecondB[3]!.arrivalMs).toBe(baseLoop[3]!.arrivalMs);
    expect(heldAtSecondB[3]!.departureMs).toBe(baseLoop[3]!.departureMs + 300_000);
    expect(heldAtSecondB[4]!.arrivalMs).toBe(baseLoop[4]!.arrivalMs + 300_000);
  });

  it("rejects mismatched imports, duplicate targets and stale out-of-order run responses", () => {
    const context: BaselineContext = {
      baselineId: "fixture-weekday-v1",
      feedVersion: "fixture-v1",
      populationBuildId: "pop-v1",
      pilotScope: "fixture",
      firstDate: "2027-01-01",
      lastDate: "2027-12-31",
      plannerVersion: PLANNER_VERSION,
      validTripInstanceIds: new Set(["fixture-v1:rail:1:2027-01-12"]),
      validEdgeKeys: new Set(["E:EB"]),
    };

    const staleImport = parseScenarioJson(
      JSON.stringify({
        schemaVersion: 1,
        baselineId: "old-baseline-v0",
        serviceDate: "2027-01-12",
        timeZone: "Europe/Zurich",
        noticePolicy: "advance",
        seed: 1,
        interventions: [],
      }),
      context,
    );
    expect(staleImport.ok).toBe(false);

    const dupEdits: ScenarioDefinition = {
      schemaVersion: 1,
      baselineId: "fixture-weekday-v1",
      serviceDate: "2027-01-12",
      timeZone: "Europe/Zurich",
      noticePolicy: "advance",
      seed: 1,
      interventions: [
        { id: "e1", kind: "cancel_trip", tripInstanceId: "fixture-v1:rail:1:2027-01-12" },
        {
          id: "e2",
          kind: "delay_trip",
          tripInstanceId: "fixture-v1:rail:1:2027-01-12",
          fromStopSequence: 0,
          delaySeconds: 300,
        },
      ],
    };
    expect(validateScenario(dupEdits, context).ok).toBe(false);

    // Monotonic run guard rejects stale worker responses after rapid reruns or reset.
    const guard = createRunGuard();
    const first = guard.begin();
    const second = guard.begin();
    expect(guard.isCurrent(first)).toBe(false);
    expect(guard.isCurrent(second)).toBe(true);
    guard.invalidate(); // simulates Reset
    expect(guard.isCurrent(second)).toBe(false);
  });
});
