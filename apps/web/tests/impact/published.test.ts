/**
 * Regional impact on the timetable and population that ship with the app. The numbers of one edition
 * are in the release notes; what is checked here has to hold for every edition.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { emissionRegisterSchema, transitManifestSchema } from "../../src/domain/contracts";
import { BUDGETS, summarizeAccess } from "../../src/features/impact/engine/access";
import { checkTrips, type ReachData } from "../../src/features/impact/engine/dataset";
import { pathLengths } from "../../src/features/impact/engine/distance";
import { buildLedger, summarizeFootprint } from "../../src/features/impact/engine/footprint";
import {
  defaultDeparture,
  departureAt,
  pilotTrips,
  stationId,
  supplyEdits,
} from "../../src/features/impact/engine/pilot";
import {
  buildRailDay,
  itineraryTo,
  NEVER,
  NO_EDITS,
  overlayOf,
  searchReach,
  type Overlay,
} from "../../src/features/impact/engine/reach";
import { summarizeTravelers } from "../../src/features/impact/engine/travelers";
import { parseTimetable } from "../../src/features/mobility/data/timetable";
import { ServiceCalendar } from "../../src/features/mobility/engine/time";
import { parseRecords } from "../../src/features/population/data/records";
import {
  buildPilotBaseline,
  PILOT_COMMUNES,
  PILOT_DEFAULT_DATE,
  PILOT_INTERCHANGE_STOPS,
} from "../../src/features/scenarios/engine/pilot";
import { runScenario } from "../../src/features/scenarios/engine/replan";
import type { Intervention } from "../../src/features/scenarios/engine/schema";
import { searchConnections } from "../../src/features/scenarios/engine/transit";
import { atlas, catalog } from "../published";

const file = (name: string) => readFileSync(join(import.meta.dirname, "../../public/data", name));
const unzip = (bytes: Uint8Array) => new Uint8Array(gunzipSync(bytes)).buffer;
const manifest = transitManifestSchema.parse(JSON.parse(file("transit.json").toString()));
const register = emissionRegisterSchema.parse(JSON.parse(file("emissions.json").toString()));
const calendar = new ServiceCalendar(manifest.timezone, manifest.firstDate, manifest.lastDate);
const rail = parseTimetable(unzip(file("transit-rail.bin")), calendar.dayCount);
const baseline = buildPilotBaseline(
  rail,
  calendar,
  parseRecords(unzip(file("population.bin"))),
  manifest.feedVersion,
  PILOT_DEFAULT_DATE,
  { firstDate: manifest.firstDate, lastDate: manifest.lastDate },
);
const target = baseline.suggestedService!;
const run = (interventions: Intervention[]) => {
  const result = runScenario(baseline, {
    schemaVersion: 1,
    baselineId: baseline.baselineId,
    serviceDate: PILOT_DEFAULT_DATE,
    timeZone: "Europe/Zurich",
    noticePolicy: "advance",
    seed: 1,
    interventions,
  });
  if (!result.ok) throw new Error(result.issues[0]?.message);
  return result;
};
const canceled = run([{ id: "a", kind: "cancel_trip", tripInstanceId: target.tripInstanceId }]);

const day = buildRailDay(rail, calendar, manifest.feedVersion, PILOT_DEFAULT_DATE);
const departure = (target.firstBoardMs - day.epoch) / 1000;
const overlay = overlayOf(day, supplyEdits(canceled));
const numbers = [...PILOT_COMMUNES.map(({ stopNumber }) => stopNumber), ...PILOT_INTERCHANGE_STOPS];
const place = (number: number) => ({ id: stationId(number), name: String(number) });
const inventory = [...day.served].filter((number) => atlas.get(stationId(number)) !== undefined);

function reachWith(change: Overlay): ReachData {
  const table = (used?: Overlay) => {
    const searches = numbers.map((origin) => searchReach(day, origin, departure, used));
    return {
      seconds: Int32Array.from(
        searches.flatMap(({ elapsed }) => inventory.map((to) => elapsed[day.rowOf.get(to)!]!)),
      ),
      proven: Int32Array.from(searches.flatMap(({ proven }) => inventory.map(() => proven))),
    };
  };
  return {
    origins: numbers.map(place),
    destinations: inventory.map(place),
    before: table(),
    after: table(change),
  };
}

describe("reach on the published timetable", () => {
  it("starts from stations of the official index and knows every destination", () => {
    for (const number of numbers) {
      expect(atlas.get(stationId(number))?.kind).toBe("station");
      expect(day.starts.has(number)).toBe(true);
    }
    expect(inventory.length).toBeGreaterThan(1000);
    const reach = reachWith(overlay);
    numbers.forEach((_, origin) => {
      expect(summarizeAccess(reach, origin, 60)).toMatchObject({
        unknown: 0,
        eligible: inventory.length - 1,
      });
    });
  });

  it("shows no difference for a scenario that changes nothing", () => {
    const reach = reachWith(overlayOf(day, NO_EDITS));
    expect(reach.after).toEqual(reach.before);
  });

  it("never gains from a cancellation, grows with the budget and explains every loss", () => {
    const reach = reachWith(overlay);
    let lost = 0;
    numbers.forEach((origin, row) => {
      const counts = BUDGETS.map((budget) => summarizeAccess(reach, row, budget));
      expect(counts.every(({ gained }) => gained === 0)).toBe(true);
      const before = counts.map((count) => count.before!);
      expect([...before].sort((a, b) => a - b)).toEqual(before);
      const search = searchReach(day, origin, departure);
      inventory.forEach((to, column) => {
        const cell = row * inventory.length + column;
        if (reach.before.seconds[cell] === reach.after.seconds[cell]) return;
        lost++;
        const way = itineraryTo(day, origin, to, departure, search)!;
        expect(way.legs.map((leg) => leg.tripInstanceId)).toContain(target.tripInstanceId);
      });
    });
    // Not a promise of the timetable: without any loss, the guided example would show nothing.
    expect(lost).toBeGreaterThan(0);
  });

  it("is never slower than the search of Scenario Lab, and the same where both know the way", () => {
    let same = 0;
    for (const change of [undefined, overlay]) {
      const blocked = new Set(change ? [target.tripInstanceId] : []);
      for (const origin of numbers) {
        const search = searchReach(day, origin, departure, change);
        for (const to of numbers) {
          if (to === origin) continue;
          const { best } = searchConnections(
            baseline.index,
            {
              originStop: origin,
              destinationStop: to,
              plannedDepartureMs: target.firstBoardMs,
              earliestDepartureMs: target.firstBoardMs,
              latestDepartureMs: target.firstBoardMs + 90 * 60_000,
              walkAccessSeconds: 0,
              walkEgressSeconds: 0,
            },
            blocked,
          );
          const elapsed = search.elapsed[day.rowOf.get(to)!]!;
          if (best === null) continue;
          const reference = (best.arrivalMs - target.firstBoardMs) / 1000;
          expect(elapsed).not.toBe(NEVER);
          expect(elapsed).toBeLessThanOrEqual(reference);
          const way = itineraryTo(day, origin, to, departure, search, change)!;
          expect(way.arrivalMs).toBe(target.firstBoardMs + elapsed * 1000);
          const known = way.legs.every(
            (leg) =>
              numbers.includes(leg.boardStopNumber) && numbers.includes(leg.alightStopNumber),
          );
          if (way.legs.length > 2 || !known) continue;
          expect(elapsed).toBe(reference);
          same++;
        }
      }
    }
    expect(same).toBeGreaterThan(100);
  });
});

describe("the requested departure", () => {
  const [early, late] = [...baseline.services].sort((a, b) => a.firstBoardMs - b.firstBoardMs);
  const usual = (interventions: Intervention[]) =>
    defaultDeparture(baseline, supplyEdits(run(interventions)));

  it("is when the first changed train leaves, whatever the order of the edits", () => {
    const ids = [late!, early!].map(({ tripInstanceId }) => tripInstanceId);
    const cancel = ids.map((tripInstanceId, row) => ({
      id: `e${row}`,
      kind: "cancel_trip" as const,
      tripInstanceId,
    }));
    expect(usual(cancel)).toBe(early!.firstBoardMs);
    expect(usual([...cancel].reverse())).toBe(early!.firstBoardMs);
  });

  it("follows an extra train, which may leave before its template", () => {
    const extra = (departureShiftSeconds: number) =>
      usual([
        {
          id: "x",
          kind: "add_trip",
          templateTripInstanceId: target.tripInstanceId,
          newTripInstanceId: "hyp:1",
          departureShiftSeconds,
        },
      ]);
    expect(extra(-600)).toBe(target.firstBoardMs - 600_000);
    expect(extra(300)).toBe(target.firstBoardMs + 300_000);
  });

  it("is the suggested train when nobody touches one", () => {
    expect(usual([{ id: "w", kind: "reduce_commute_demand", fraction: 0.5 }])).toBe(
      target.firstBoardMs,
    );
  });

  it("means the night after for a train of the late evening", () => {
    const at = (time: string, train: string) => {
      const instant = departureAt(
        calendar,
        PILOT_DEFAULT_DATE,
        time,
        calendar.parse(`${PILOT_DEFAULT_DATE}T${train}`)!,
      )!;
      return calendar.format(instant);
    };
    expect(at("00:15", "23:50")).toBe("2027-01-14T00:15");
    expect(at("23:10", "23:50")).toBe("2027-01-13T23:10");
    expect(at("00:15", "06:53")).toBe("2027-01-13T00:15");
  });
});

describe("trips and emissions of the pilot", () => {
  const origins = numbers.map(place);
  const trips = pilotTrips(canceled.outcomes, rail);

  it("keep the partition of Scenario Lab", () => {
    checkTrips(trips, origins);
    const { metrics } = canceled;
    expect(summarizeTravelers(trips)).toMatchObject({
      trips: metrics.totalDemands,
      completed: metrics.completedBoth,
      unchanged: metrics.completedUnchanged,
      lost: metrics.lostCompletion,
      gained: metrics.gainedCompletion,
      incomplete: metrics.incompleteBoth,
      removed: 0,
      unresolved: metrics.unresolved,
      people: metrics.changedPeople,
    });
  });

  it("have a zero difference without a change", () => {
    const summary = summarizeTravelers(pilotTrips(run([]).outcomes, rail));
    expect(summary).toMatchObject({ lost: 0, gained: 0, people: 0 });
    expect(summary.delay).toMatchObject({ net: 0, positive: 0 });
  });

  it("emit the published factor times the checked distance", () => {
    const [factor] = register.factors;
    const [emitted, travelled] = factor!.inputs.map(({ value }) => value);
    // Million tonnes over million passenger kilometres, in grams per kilometre.
    expect(factor!.gramsPerKm).toBeCloseTo((emitted! * 1e6) / travelled!, 4);
    expect(catalog.datasets.map(({ id }) => id)).toContain(factor!.datasetId);

    const summary = summarizeFootprint(buildLedger(trips, register).trips);
    expect(summary.quantifiedPairs).toBeGreaterThan(0);
    const { total, metres } = summary;
    expect(total!.before).toBeCloseTo((metres.before / 1000) * factor!.gramsPerKm, 3);
    expect(total!.after).toBeCloseTo((metres.after / 1000) * factor!.gramsPerKm, 3);
  });

  it("measure paths a little longer than the straight line", () => {
    const metres = pathLengths(rail);
    const way = canceled.outcomes.find(
      ({ baseline: plan }) => plan?.legs[0]?.tripInstanceId === target.tripInstanceId,
    )!.baseline!.legs[0]!;
    let length = 0;
    for (let at = way.boardPosition; at < way.alightPosition; at++) length += metres(way.trip, at)!;
    const [a, b] = [way.boardStopNumber, way.alightStopNumber].map(
      (number) => atlas.get(stationId(number))!.center,
    );
    const straight =
      111_195 * Math.hypot(b![1] - a![1], (b![0] - a![0]) * Math.cos((a![1] * Math.PI) / 180));
    expect(length).toBeGreaterThan(straight * 0.99);
    expect(length).toBeLessThan(straight * 1.5);
  });
});
