import { describe, expect, it } from "vitest";
import type { Timetable } from "../../src/features/mobility/data/timetable";
import { ServiceCalendar } from "../../src/features/mobility/engine/time";
import { WEIGHT_UNIT, type PopulationRecords } from "../../src/features/population/data/records";
import { buildPilotBaseline, type PilotCommune } from "../../src/features/scenarios/engine/pilot";
import { runScenario } from "../../src/features/scenarios/engine/replan";
import {
  canonicalScenarioKey,
  formatTripInstanceId,
  MAX_SCENARIO_BYTES,
  parseScenarioJson,
  PLANNER_VERSION,
  validateScenario,
  type BaselineContext,
  type ScenarioDefinition,
} from "../../src/features/scenarios/engine/schema";

const DATE = "2027-01-13";
const FEED = "20261219";

const COMMUNES: PilotCommune[] = [
  { bfs: 1, name: "Alpha", stopNumber: 8500001, stopName: "Alpha" },
  { bfs: 2, name: "Beta", stopNumber: 8500002, stopName: "Beta" },
  { bfs: 3, name: "Gamma", stopNumber: 8500003, stopName: "Gamma" },
];

type FakeTripSpec = {
  route: string;
  stops: number[]; // indices into COMMUNES
  startMin: number;
  arrivalOffsetsMin: number[];
  departureOffsetsMin: number[];
};

function makeTimetable(specs: FakeTripSpec[]): Timetable {
  const stopNums = COMMUNES.map((c) => c.stopNumber);
  const stopNames = COMMUNES.map((c) => c.stopName);

  const patternFirst: number[] = [0];
  const patternStop: number[] = [];
  const patternLeg: number[] = [];
  const profileFirst: number[] = [0];
  const profileArrival: number[] = [];
  const profileDeparture: number[] = [];
  const profileClosed: number[] = [];
  const routes: Timetable["routes"][number][] = [];
  const journeyPattern: number[] = [];
  const journeyProfile: number[] = [];
  const journeyRoute: number[] = [];
  const tripJourney: number[] = [];
  const tripStart: number[] = [];
  const tripNumber: number[] = [];

  specs.forEach((spec, idx) => {
    routes.push({
      id: `R-${idx}`,
      name: spec.route,
      category: "S",
      type: 109,
      agency: 0,
      onRequest: false,
    });
    for (let i = 0; i < spec.stops.length; i++) {
      patternStop.push(spec.stops[i]!);
      patternLeg.push(-1);
      profileArrival.push(spec.arrivalOffsetsMin[i]! * 60);
      profileDeparture.push(spec.departureOffsetsMin[i]! * 60);
      profileClosed.push(0);
    }
    patternFirst.push(patternStop.length);
    profileFirst.push(profileArrival.length);
    journeyPattern.push(idx);
    journeyProfile.push(idx);
    journeyRoute.push(idx);
    tripJourney.push(idx);
    tripStart.push(spec.startMin);
    tripNumber.push(1000 + idx);
  });

  return {
    mode: "rail",
    stops: {
      count: stopNums.length,
      number: stopNums,
      name: (s) => stopNames[s]!,
      platform: () => "1",
      lon: (s) => 8.2 + s * 0.1,
      lat: (s) => 47.4 + s * 0.05,
    },
    patterns: {
      count: specs.length,
      first: new Uint32Array(patternFirst),
      stop: patternStop,
      leg: patternLeg,
    },
    profiles: {
      first: new Uint32Array(profileFirst),
      arrival: new Int32Array(profileArrival),
      departure: new Int32Array(profileDeparture),
      closed: profileClosed,
    },
    journeys: {
      count: specs.length,
      pattern: journeyPattern,
      profile: journeyProfile,
      route: journeyRoute,
      headsign: (j) => stopNames[specs[j]!.stops.at(-1)!]!,
    },
    trips: {
      count: specs.length,
      journey: tripJourney,
      start: tripStart,
      number: tripNumber,
    },
    routes,
    agencies: ["TestRail"],
    legs: {
      count: 0,
      first: new Uint32Array([0]),
      x: new Float32Array(0),
      y: new Float32Array(0),
      along: new Float32Array(0),
    },
    runsOn: (_trip, day) => day >= 0,
  };
}

function makeRecords(
  people: {
    homeZone: number;
    trips: { departureMin: number; minutes: number; destZone: number }[];
  }[],
): PopulationRecords {
  const zoneRecords = new Uint32Array(COMMUNES.length);
  const hhFirstPerson: number[] = [0];
  const hhNumber: number[] = [];
  const hhSize: number[] = [];
  const hhWeight: number[] = [];
  const personHome: number[] = [];
  const personWeight: number[] = [];
  const personFirstTrip: number[] = [0];
  const tripPerson: number[] = [];
  const tripDep: number[] = [];
  const tripMin: number[] = [];
  const tripOrigin: number[] = [];
  const tripDest: number[] = [];
  const tripAct: number[] = [];
  const tripPurp: number[] = [];

  // Group by homeZone so zoneRecords prefix sums match.
  const ordered = people
    .map((p, i) => ({ ...p, origIndex: i }))
    .sort((a, b) => a.homeZone - b.homeZone || a.origIndex - b.origIndex);

  ordered.forEach((p, idx) => {
    zoneRecords[p.homeZone]! += 1;
    hhNumber.push(100000 + idx);
    hhSize.push(1);
    hhWeight.push(50 * WEIGHT_UNIT);
    hhFirstPerson.push(idx + 1);
    personHome.push(p.homeZone);
    personWeight.push(50 * WEIGHT_UNIT);
    let cur = p.homeZone;
    for (const tr of p.trips) {
      tripPerson.push(idx);
      tripDep.push(tr.departureMin);
      tripMin.push(tr.minutes);
      tripOrigin.push(cur);
      tripDest.push(tr.destZone);
      tripAct.push(1);
      tripPurp.push(0);
      cur = tr.destZone;
    }
    personFirstTrip.push(tripDep.length);
  });

  const zoneFirstHh = new Uint32Array(COMMUNES.length + 1);
  for (let z = 0; z < COMMUNES.length; z++) zoneFirstHh[z + 1] = zoneFirstHh[z]! + zoneRecords[z]!;

  return {
    buildId: "fixturepop",
    communes: COMMUNES.length,
    zones: COMMUNES.length,
    zone: {
      number: new Uint16Array(COMMUNES.map((c) => c.bfs)),
      lon: new Float32Array([8.2, 8.3, 8.4]),
      lat: new Float32Array([47.4, 47.45, 47.5]),
      residents: new Uint32Array([1000, 1000, 1000]),
      households: new Uint32Array([500, 500, 500]),
      firstHousehold: zoneFirstHh,
    },
    household: {
      count: ordered.length,
      size: new Uint8Array(hhSize),
      weight: new Uint32Array(hhWeight),
      number: new Uint32Array(hhNumber),
      firstPerson: new Uint32Array(hhFirstPerson),
    },
    person: {
      count: ordered.length,
      household: new Uint32Array(ordered.map((_, i) => i)),
      home: new Uint16Array(personHome),
      weight: new Uint32Array(personWeight),
      age: new Uint8Array(ordered.length).fill(3),
      role: new Uint8Array(ordered.length).fill(4),
      work: new Int16Array(ordered.length).fill(1),
      education: new Int16Array(ordered.length).fill(-1),
      firstTrip: new Uint32Array(personFirstTrip),
    },
    trip: {
      count: tripDep.length,
      person: new Uint32Array(tripPerson),
      departure: new Uint16Array(tripDep),
      minutes: new Uint16Array(tripMin),
      origin: new Uint16Array(tripOrigin),
      destination: new Uint16Array(tripDest),
      activity: new Uint8Array(tripAct),
      purpose: new Uint8Array(tripPurp),
    },
  };
}

const CALENDAR = new ServiceCalendar("Europe/Zurich", "2027-01-01", "2027-01-31");

describe("WP 02 · scenario schema and canonical identity", () => {
  const tripId1 = formatTripInstanceId(FEED, "rail", 10, DATE);
  const tripId2 = formatTripInstanceId(FEED, "rail", 20, DATE);
  const context: BaselineContext = {
    baselineId: `${FEED}:fixturepop:test-pilot`,
    feedVersion: FEED,
    populationBuildId: "fixturepop",
    pilotScope: "test-pilot",
    firstDate: "2027-01-01",
    lastDate: "2027-01-31",
    plannerVersion: PLANNER_VERSION,
    validTripInstanceIds: new Set([tripId1, tripId2]),
  };

  const valid: ScenarioDefinition = {
    schemaVersion: 1,
    baselineId: context.baselineId,
    serviceDate: DATE,
    timeZone: "Europe/Zurich",
    noticePolicy: "advance",
    seed: 42,
    title: "Cancel morning train",
    interventions: [{ id: "e1", kind: "cancel_trip", tripInstanceId: tripId1 }],
  };

  it("accepts a valid scenario and excludes title and edit order from canonical identity", () => {
    const a: ScenarioDefinition = {
      ...valid,
      title: "Title A",
      interventions: [
        { id: "a", kind: "cancel_trip", tripInstanceId: tripId1 },
        { id: "b", kind: "cancel_trip", tripInstanceId: tripId2 },
      ],
    };
    const b: ScenarioDefinition = {
      ...valid,
      title: "Completely Different Title",
      interventions: [
        { id: "x", kind: "cancel_trip", tripInstanceId: tripId2 },
        { id: "y", kind: "cancel_trip", tripInstanceId: tripId1 },
      ],
    };
    const ra = validateScenario(a, context);
    const rb = validateScenario(b, context);
    expect(ra.ok).toBe(true);
    expect(rb.ok).toBe(true);
    expect(canonicalScenarioKey(a, context)).toBe(canonicalScenarioKey(b, context));
  });

  it("rejects invalid schema versions, stale feeds, bad dates, duplicates and huge payloads", () => {
    expect(validateScenario({ ...valid, schemaVersion: 2 }, context).ok).toBe(false);
    expect(validateScenario({ ...valid, baselineId: "other" }, context).ok).toBe(false);
    expect(validateScenario({ ...valid, serviceDate: "2028-05-01" }, context).ok).toBe(false);
    expect(validateScenario({ ...valid, seed: -1 }, context).ok).toBe(false);
    expect(
      validateScenario(
        {
          ...valid,
          interventions: [
            { id: "e1", kind: "cancel_trip", tripInstanceId: "oldfeed:rail:10:2027-01-13" },
          ],
        },
        context,
      ).ok,
    ).toBe(false);
    expect(
      validateScenario(
        {
          ...valid,
          interventions: [
            { id: "e1", kind: "cancel_trip", tripInstanceId: tripId1 },
            { id: "e2", kind: "cancel_trip", tripInstanceId: tripId1 },
          ],
        },
        context,
      ).ok,
    ).toBe(false);
    expect(
      validateScenario(
        {
          ...valid,
          interventions: [
            { id: "r1", kind: "close_road", edgeKey: "1/0-1", startSeconds: 100, endSeconds: 100 },
          ],
        },
        context,
      ).ok,
    ).toBe(false);
    expect(validateScenario(valid, context, MAX_SCENARIO_BYTES + 1).ok).toBe(false);
    expect(parseScenarioJson("{bad json", context).ok).toBe(false);
  });
});

describe("WP 03 · cancellation, no-op invariance and denominator integrity", () => {
  // Fixture B: T3 (08:08 -> 08:20), T4 (08:28 -> 08:40), T5 (08:10 Alpha->Beta for rider C).
  const timetable = makeTimetable([
    {
      route: "T3",
      stops: [1, 2],
      startMin: 488,
      arrivalOffsetsMin: [0, 12],
      departureOffsetsMin: [0, 12],
    },
    {
      route: "T4",
      stops: [1, 2],
      startMin: 508,
      arrivalOffsetsMin: [0, 12],
      departureOffsetsMin: [0, 12],
    },
    {
      route: "T5",
      stops: [0, 1],
      startMin: 490,
      arrivalOffsetsMin: [0, 10],
      departureOffsetsMin: [0, 10],
    },
  ]);

  // Rider A (Beta->Gamma at 08:00, next activity at 10:00 -> can take T4, +20 min)
  // Rider B (Beta->Gamma at 08:00, next activity at 08:35 -> misses cutoff for T4 -> lost_completion)
  // Rider C (Alpha->Beta at 08:00, rides T5 -> unchanged)
  const records = makeRecords([
    {
      homeZone: 1,
      trips: [
        { departureMin: 480, minutes: 25, destZone: 2 },
        { departureMin: 600, minutes: 25, destZone: 1 },
      ],
    },
    {
      homeZone: 1,
      trips: [
        { departureMin: 480, minutes: 25, destZone: 2 },
        { departureMin: 515, minutes: 25, destZone: 1 },
      ],
    },
    {
      homeZone: 0,
      trips: [{ departureMin: 480, minutes: 20, destZone: 1 }],
    },
  ]);

  const baseline = buildPilotBaseline(timetable, CALENDAR, records, FEED, DATE, {
    communes: COMMUNES,
    interchangeStops: [],
    scope: "fixture-b",
    firstDate: "2027-01-01",
    lastDate: "2027-01-31",
  });

  it("produces zero changes on a no-op run", () => {
    const res = runScenario(baseline, {
      schemaVersion: 1,
      baselineId: baseline.baselineId,
      serviceDate: DATE,
      timeZone: "Europe/Zurich",
      noticePolicy: "advance",
      seed: 1,
      interventions: [],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.metrics.changedDemands).toBe(0);
    expect(res.metrics.directlyExposedDemands).toBe(0);
    expect(res.metrics.arrivalDelta.totalPersonMinutes).toBe(0);
    expect(res.serviceDeltas).toEqual([]);
  });

  it("matches Fixture B exact counts, signed arrival deltas and boarding ledger", () => {
    const t3Id = formatTripInstanceId(FEED, "rail", 0, DATE);
    const t4Id = formatTripInstanceId(FEED, "rail", 1, DATE);

    const res = runScenario(baseline, {
      schemaVersion: 1,
      baselineId: baseline.baselineId,
      serviceDate: DATE,
      timeZone: "Europe/Zurich",
      noticePolicy: "advance",
      seed: 1,
      interventions: [{ id: "cancel-t3", kind: "cancel_trip", tripInstanceId: t3Id }],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // Only the 3 morning trips have baseline rail itineraries (return trips at 10:00/08:35 have no Gamma->Beta train).
    expect(res.metrics.completedBoth).toBe(2);
    expect(res.metrics.completedChanged).toBe(1);
    expect(res.metrics.completedUnchanged).toBe(1);
    expect(res.metrics.lostCompletion).toBe(1);
    expect(res.metrics.directlyExposedDemands).toBe(2);
    expect(res.metrics.changedPeople).toBe(2);

    // Paired completions are Rider A (+20 min = +1200 s) and Rider C (0 s) -> mean +600 s (+10 min).
    expect(res.metrics.arrivalDelta.count).toBe(2);
    expect(res.metrics.arrivalDelta.meanSeconds).toBe(600);
    expect(res.metrics.arrivalDelta.totalPersonMinutes).toBe(20);
    expect(res.metrics.arrivalDelta.delayedCount).toBe(1);
    expect(res.metrics.arrivalDelta.savedCount).toBe(0);

    // Boarding ledger: T3 loses 2 boardings (now 0), T4 gains 1 boarding.
    const t3Delta = res.serviceDeltas.find((d) => d.tripInstanceId === t3Id);
    const t4Delta = res.serviceDeltas.find((d) => d.tripInstanceId === t4Id);
    expect(t3Delta).toMatchObject({
      canceled: true,
      baselineBoardings: 2,
      scenarioBoardings: 0,
      deltaBoardings: -2,
    });
    expect(t4Delta).toMatchObject({
      canceled: false,
      baselineBoardings: 0,
      scenarioBoardings: 1,
      deltaBoardings: 1,
    });

    // Lost rider B records both the canceled T3 and after-cutoff T4 in rejected candidates.
    const lost = res.affectedOutcomes.find((o) => o.partition === "lost_completion");
    expect(lost?.rejectedCandidates.some((r) => r.reason === "canceled")).toBe(true);
    expect(lost?.rejectedCandidates.some((r) => r.reason === "after_cutoff")).toBe(true);
  });

  it("replans onto a 1-transfer itinerary when the direct train is canceled and respects min transfer time", () => {
    const tt = makeTimetable([
      // Direct Alpha -> Gamma at 08:05 -> 08:25
      {
        route: "IC1",
        stops: [0, 2],
        startMin: 485,
        arrivalOffsetsMin: [0, 20],
        departureOffsetsMin: [0, 20],
      },
      // Feeder Alpha -> Beta at 08:10 -> 08:20
      {
        route: "S1",
        stops: [0, 1],
        startMin: 490,
        arrivalOffsetsMin: [0, 10],
        departureOffsetsMin: [0, 10],
      },
      // Too tight at Beta: leaves 08:22 (only 2 min < 4 min minimum)
      {
        route: "S2-tight",
        stops: [1, 2],
        startMin: 502,
        arrivalOffsetsMin: [0, 10],
        departureOffsetsMin: [0, 10],
      },
      // Valid connection at Beta: leaves 08:26 (6 min >= 4 min minimum), arrives 08:36
      {
        route: "S2-ok",
        stops: [1, 2],
        startMin: 506,
        arrivalOffsetsMin: [0, 10],
        departureOffsetsMin: [0, 10],
      },
    ]);
    const rec = makeRecords([
      { homeZone: 0, trips: [{ departureMin: 480, minutes: 30, destZone: 2 }] },
    ]);
    const base = buildPilotBaseline(tt, CALENDAR, rec, FEED, DATE, {
      communes: COMMUNES,
      interchangeStops: [],
      scope: "fixture-transfer",
      firstDate: "2027-01-01",
      lastDate: "2027-01-31",
    });

    const ic1Id = formatTripInstanceId(FEED, "rail", 0, DATE);
    const res = runScenario(base, {
      schemaVersion: 1,
      baselineId: base.baselineId,
      serviceDate: DATE,
      timeZone: "Europe/Zurich",
      noticePolicy: "advance",
      seed: 1,
      interventions: [{ id: "c1", kind: "cancel_trip", tripInstanceId: ic1Id }],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const outcome = res.outcomes[0]!;
    expect(outcome.partition).toBe("completed_both");
    expect(outcome.scenario?.transfers).toBe(1);
    expect(outcome.scenario?.legs.map((l) => l.route.name)).toEqual(["S1", "S2-ok"]);
    expect(outcome.arrivalDeltaSeconds).toBe(11 * 60); // 08:41 vs 08:30 door-to-door (+11 min)
    expect(outcome.rejectedCandidates.some((r) => r.reason === "missed_transfer")).toBe(true);
  });
});
