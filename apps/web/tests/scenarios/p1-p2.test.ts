/**
 * Unit & real-data tests for optional P1 (`ATL-0613`) and P2 (`ATL-0614`) Scenario Lab features:
 * - Hypothetical extra departure (`add_trip`) benefiting non-exposed riders
 * - Seeded work-from-home demand suppression (`reduce_commute_demand`) separate from stranded trips
 * - Combined edits with compatibility validation & non-additive interaction proofs
 * - Second real pilot corridor (`bern-thun-olten-rail-v1`)
 * - MATSim XML v2/v6 export bundle & `output_plans.xml` comparator
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { transitManifestSchema } from "../../src/domain/contracts";
import { parseTimetable } from "../../src/features/mobility/data/timetable";
import { ServiceCalendar } from "../../src/features/mobility/engine/time";
import { parseRecords } from "../../src/features/population/data/records";
import {
  compareNativeVsMatsim,
  exportMatsimCase,
  parseMatsimOutputPlans,
} from "../../src/features/scenarios/engine/matsim";
import {
  buildPilotBaseline,
  PILOT_CORRIDORS,
  PILOT_DEFAULT_DATE,
  PILOT_DEFAULT_SEED,
  SECOND_PILOT_SCOPE,
} from "../../src/features/scenarios/engine/pilot";
import { isPersonSelectedForWfh, runScenario } from "../../src/features/scenarios/engine/replan";
import { validateScenario } from "../../src/features/scenarios/engine/schema";

const file = (name: string) => readFileSync(join(import.meta.dirname, "../../public/data", name));
const unzip = (bytes: Uint8Array) => new Uint8Array(gunzipSync(bytes)).buffer;

const transitManifest = transitManifestSchema.parse(JSON.parse(file("transit.json").toString()));
const calendar = new ServiceCalendar(
  transitManifest.timezone,
  transitManifest.firstDate,
  transitManifest.lastDate,
);
const rail = parseTimetable(unzip(file("transit-rail.bin")), calendar.dayCount);
const records = parseRecords(unzip(file("population.bin")));

describe("WP 13 (P1): extra departures, WFH suppression, combined edits and second pilot", () => {
  const baseline = buildPilotBaseline(
    rail,
    calendar,
    records,
    transitManifest.feedVersion,
    PILOT_DEFAULT_DATE,
    { firstDate: transitManifest.firstDate, lastDate: transitManifest.lastDate },
  );

  it("injects an explicitly hypothetical extra departure and finds riders who arrive earlier", () => {
    const target = baseline.suggestedService!;
    const hypId = `hyp:${target.tripInstanceId}:-10m`;
    const res = runScenario(baseline, {
      schemaVersion: 1,
      baselineId: baseline.baselineId,
      serviceDate: PILOT_DEFAULT_DATE,
      timeZone: "Europe/Zurich",
      noticePolicy: "advance",
      seed: PILOT_DEFAULT_SEED,
      title: "Extra morning relief S19 (-10 min)",
      interventions: [
        {
          id: "add-01",
          kind: "add_trip",
          templateTripInstanceId: target.tripInstanceId,
          newTripInstanceId: hypId,
          departureShiftSeconds: -600,
          label: "relief",
        },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.addedTripInstanceIds.has(hypId)).toBe(true);
    const extraRow = res.serviceDeltas.find((s) => s.tripInstanceId === hypId);
    expect(extraRow).toBeDefined();
    expect(extraRow!.hypothetical).toBe(true);
    expect(extraRow!.baselineBoardings).toBe(0);
    expect(extraRow!.scenarioBoardings).toBeGreaterThan(0);

    // Riders switching to the hypothetical extra service arrive earlier (negative delta / saved minutes).
    expect(res.metrics.arrivalDelta.savedCount).toBeGreaterThan(0);
    expect(res.metrics.arrivalDelta.savedPersonMinutes).toBeGreaterThan(0);
    expect(res.metrics.indirectlyAffectedDemands).toBeGreaterThan(0);
    expect(res.metrics.lostCompletion).toBe(0);
  });

  it("suppresses a seeded fraction of eligible work commutes separately from stranded trips", () => {
    // Monotonic nested subsets: everyone selected at 25% stays selected at 50%.
    for (let person = 1; person <= 200; person++) {
      if (isPersonSelectedForWfh(person, PILOT_DEFAULT_SEED, 0.25)) {
        expect(isPersonSelectedForWfh(person, PILOT_DEFAULT_SEED, 0.5)).toBe(true);
      }
    }

    const res = runScenario(baseline, {
      schemaVersion: 1,
      baselineId: baseline.baselineId,
      serviceDate: PILOT_DEFAULT_DATE,
      timeZone: "Europe/Zurich",
      noticePolicy: "advance",
      seed: PILOT_DEFAULT_SEED,
      interventions: [
        {
          id: "wfh-01",
          kind: "reduce_commute_demand",
          fraction: 0.25,
          purposeFilter: "work",
        },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.metrics.removedDemand).toBeGreaterThan(0);
    expect(res.metrics.lostCompletion).toBe(0);
    expect(res.metrics.totalScenarioBoardings).toBeLessThan(res.metrics.totalBaselineBoardings);

    // Every removed demand must be an eligible work trip (`purpose === 1`); errands/leisure untouched.
    for (const o of res.outcomes) {
      if (o.partition === "removed_demand") {
        expect(o.demand.purpose).toBe(1);
        expect(o.scenario).toBeNull();
      } else if (o.demand.purpose !== 1) {
        expect(o.changed).toBe(false);
      }
    }
  });

  it("rejects ambiguous overlapping combined edits and demonstrates non-additive combined effects", () => {
    const target = baseline.suggestedService!;

    // Overlapping road closure windows on the same edge are rejected.
    const overlappingRoad = validateScenario(
      {
        schemaVersion: 1,
        baselineId: baseline.baselineId,
        serviceDate: PILOT_DEFAULT_DATE,
        timeZone: "Europe/Zurich",
        noticePolicy: "advance",
        seed: PILOT_DEFAULT_SEED,
        interventions: [
          {
            id: "r1",
            kind: "close_road",
            edgeKey: "pilot:a1-baregg:eb",
            startSeconds: 8 * 3600,
            endSeconds: 8 * 3600 + 1800,
          },
          {
            id: "r2",
            kind: "close_road",
            edgeKey: "pilot:a1-baregg:eb",
            startSeconds: 8 * 3600 + 900,
            endSeconds: 9 * 3600,
          },
        ],
      },
      baseline.context,
    );
    expect(overlappingRoad.ok).toBe(false);

    // Duplicate WFH rules are rejected.
    const dupWfh = validateScenario(
      {
        schemaVersion: 1,
        baselineId: baseline.baselineId,
        serviceDate: PILOT_DEFAULT_DATE,
        timeZone: "Europe/Zurich",
        noticePolicy: "advance",
        seed: PILOT_DEFAULT_SEED,
        interventions: [
          { id: "w1", kind: "reduce_commute_demand", fraction: 0.2 },
          { id: "w2", kind: "reduce_commute_demand", fraction: 0.4 },
        ],
      },
      baseline.context,
    );
    expect(dupWfh.ok).toBe(false);

    // Non-additive proof: Cancel S19 alone vs Add +5m relief alone vs Combined (Cancel + Relief).
    const hypId = `hyp:${target.tripInstanceId}:+5m`;
    const cancelOnly = runScenario(baseline, {
      schemaVersion: 1,
      baselineId: baseline.baselineId,
      serviceDate: PILOT_DEFAULT_DATE,
      timeZone: "Europe/Zurich",
      noticePolicy: "advance",
      seed: PILOT_DEFAULT_SEED,
      interventions: [{ id: "e1", kind: "cancel_trip", tripInstanceId: target.tripInstanceId }],
    });
    const addOnly = runScenario(baseline, {
      schemaVersion: 1,
      baselineId: baseline.baselineId,
      serviceDate: PILOT_DEFAULT_DATE,
      timeZone: "Europe/Zurich",
      noticePolicy: "advance",
      seed: PILOT_DEFAULT_SEED,
      interventions: [
        {
          id: "e2",
          kind: "add_trip",
          templateTripInstanceId: target.tripInstanceId,
          newTripInstanceId: hypId,
          departureShiftSeconds: 300,
        },
      ],
    });
    const combined = runScenario(baseline, {
      schemaVersion: 1,
      baselineId: baseline.baselineId,
      serviceDate: PILOT_DEFAULT_DATE,
      timeZone: "Europe/Zurich",
      noticePolicy: "advance",
      seed: PILOT_DEFAULT_SEED,
      interventions: [
        { id: "e1", kind: "cancel_trip", tripInstanceId: target.tripInstanceId },
        {
          id: "e2",
          kind: "add_trip",
          templateTripInstanceId: target.tripInstanceId,
          newTripInstanceId: hypId,
          departureShiftSeconds: 300,
        },
      ],
    });
    expect(cancelOnly.ok && addOnly.ok && combined.ok).toBe(true);
    if (!cancelOnly.ok || !addOnly.ok || !combined.ok) return;

    const sumIndividual =
      cancelOnly.metrics.arrivalDelta.totalPersonMinutes +
      addOnly.metrics.arrivalDelta.totalPersonMinutes;
    // The +5m relief absorbs the canceled S19 riders, so combined delay differs strictly from the sum!
    expect(combined.metrics.arrivalDelta.totalPersonMinutes).toBeLessThan(sumIndividual);
  });

  it("builds and runs the second real pilot corridor (Bern – Thun – Olten)", () => {
    const second = PILOT_CORRIDORS.find((c) => c.scope === SECOND_PILOT_SCOPE)!;
    const bernBaseline = buildPilotBaseline(
      rail,
      calendar,
      records,
      transitManifest.feedVersion,
      PILOT_DEFAULT_DATE,
      {
        communes: second.communes,
        interchangeStops: second.interchangeStops,
        scope: second.scope,
        firstDate: transitManifest.firstDate,
        lastDate: transitManifest.lastDate,
      },
    );
    expect(bernBaseline.demands.length).toBeGreaterThan(500);
    expect(bernBaseline.suggestedService).not.toBeNull();
    expect(bernBaseline.suggestedService!.riders).toBeGreaterThanOrEqual(3);

    const res = runScenario(bernBaseline, {
      schemaVersion: 1,
      baselineId: bernBaseline.baselineId,
      serviceDate: PILOT_DEFAULT_DATE,
      timeZone: "Europe/Zurich",
      noticePolicy: "advance",
      seed: PILOT_DEFAULT_SEED,
      interventions: [
        {
          id: "bern-cancel",
          kind: "cancel_trip",
          tripInstanceId: bernBaseline.suggestedService!.tripInstanceId,
        },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.metrics.directlyExposedDemands).toBe(bernBaseline.suggestedService!.riders);
  });
});

describe("WP 14 (P2): MATSim XML export and output_plans comparator", () => {
  const baseline = buildPilotBaseline(
    rail,
    calendar,
    records,
    transitManifest.feedVersion,
    PILOT_DEFAULT_DATE,
    { firstDate: transitManifest.firstDate, lastDate: transitManifest.lastDate },
  );

  it("exports valid MATSim XML inputs (explicitly marked not run) and compares output_plans.xml", () => {
    const target = baseline.suggestedService!;
    const res = runScenario(baseline, {
      schemaVersion: 1,
      baselineId: baseline.baselineId,
      serviceDate: PILOT_DEFAULT_DATE,
      timeZone: "Europe/Zurich",
      noticePolicy: "advance",
      seed: PILOT_DEFAULT_SEED,
      interventions: [{ id: "c1", kind: "cancel_trip", tripInstanceId: target.tripInstanceId }],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const bundle = exportMatsimCase(baseline, res, { maxPersons: 20 });
    expect(bundle.executionStatus).toBe("exported_inputs_only_not_run_in_matsim");
    expect(bundle.exportedPersons).toBe(20);
    expect(bundle.files["network.xml"]).toContain("network_v2.dtd");
    expect(bundle.files["plans.xml"]).toContain("population_v6.dtd");
    expect(bundle.files["config-scenario.xml"]).toContain("EPSG:2056");
    // Canceled trip is present in baseline schedule and absent from scenario schedule.
    expect(bundle.files["transitSchedule-baseline.xml"]).toContain(target.tripInstanceId);
    expect(bundle.files["transitSchedule-scenario.xml"]).not.toContain(target.tripInstanceId);

    // Verify MATSim output_plans.xml parser & native-vs-external comparator.
    const firstAffected = res.affectedOutcomes[0]!;
    const midnightMs =
      firstAffected.demand.plannedDepartureMs - firstAffected.demand.plannedDepartureMin * 60_000;
    const nativeArrSec = Math.round((firstAffected.scenario!.arrivalMs - midnightMs) / 1000);
    const pid = `Synth-${String(firstAffected.demand.person).padStart(6, "0")}`;
    const extArrSec = nativeArrSec + 120; // +2 min difference vs native
    const hh = String(Math.floor(extArrSec / 3600)).padStart(2, "0");
    const mm = String(Math.floor((extArrSec % 3600) / 60)).padStart(2, "0");
    const ss = String(extArrSec % 60).padStart(2, "0");

    const sampleOutputPlans = `<?xml version="1.0" encoding="UTF-8"?>
<population>
  <person id="${pid}">
    <plan selected="yes">
      <activity type="home" end_time="07:00:00"/>
      <leg mode="pt" dep_time="07:00:00" trav_time="01:04:00"/>
      <activity type="work" start_time="${hh}:${mm}:${ss}"/>
    </plan>
  </person>
</population>`;

    const parsed = parseMatsimOutputPlans(sampleOutputPlans);
    expect(parsed).toHaveLength(1);
    const cmp = compareNativeVsMatsim(
      res,
      midnightMs,
      parsed,
      "synthetic_output_parser_check",
      "Parser verification fixture",
    );
    expect(cmp.executionMode).toBe("synthetic_output_parser_check");
    expect(cmp.matchedPeople).toBe(1);
    expect(cmp.modeAgreementRate).toBe(1);
    expect(cmp.meanAbsArrivalDiffSeconds).toBe(120);
    expect(cmp.rows[0]!.arrivalDiffSeconds).toBe(120);
  });
});
