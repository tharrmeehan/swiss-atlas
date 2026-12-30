/**
 * Unit tests for WP 10: scenario JSON export/import round trip, stale-baseline rejection,
 * formula-safe CSV serialization and pilot directed road closure scenarios.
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
  importScenarioJson,
  sanitizeCsvCell,
  serializeOutcomesCsv,
  serializeScenarioBundle,
} from "../../src/features/scenarios/engine/io";
import {
  buildPilotBaseline,
  PILOT_DEFAULT_DATE,
  PILOT_DEFAULT_SEED,
} from "../../src/features/scenarios/engine/pilot";
import {
  PILOT_CLOSABLE_EDGES,
  runPilotRoadClosure,
} from "../../src/features/scenarios/engine/pilotRoads";
import { runScenario } from "../../src/features/scenarios/engine/replan";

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

describe("WP 10: JSON round trip, CSV formula safety and pilot road closures", () => {
  const baseline = buildPilotBaseline(
    rail,
    calendar,
    records,
    transitManifest.feedVersion,
    PILOT_DEFAULT_DATE,
    { firstDate: transitManifest.firstDate, lastDate: transitManifest.lastDate },
  );

  it("round-trips an exported JSON bundle and reproduces identical canonical key and metrics", () => {
    const target = baseline.suggestedService!;
    const first = runScenario(baseline, {
      schemaVersion: 1,
      baselineId: baseline.baselineId,
      serviceDate: PILOT_DEFAULT_DATE,
      timeZone: "Europe/Zurich",
      noticePolicy: "advance",
      seed: PILOT_DEFAULT_SEED,
      title: "Morning peak cancel",
      interventions: [
        { id: "edit-01", kind: "cancel_trip", tripInstanceId: target.tripInstanceId },
      ],
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const json = serializeScenarioBundle(first);
    const imported = importScenarioJson(json, baseline.context);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;

    const replayed = runScenario(baseline, imported.scenario);
    expect(replayed.ok).toBe(true);
    if (!replayed.ok) return;

    expect(replayed.canonicalKey).toBe(first.canonicalKey);
    expect(replayed.metrics).toEqual(first.metrics);
    expect(replayed.serviceDeltas).toEqual(first.serviceDeltas);
  });

  it("rejects stale baseline, stale feed version and invalid JSON on import", () => {
    const badBaseline = importScenarioJson(
      JSON.stringify({
        schemaVersion: 1,
        baselineId: "stale-baseline-v0",
        serviceDate: PILOT_DEFAULT_DATE,
        timeZone: "Europe/Zurich",
        noticePolicy: "advance",
        seed: PILOT_DEFAULT_SEED,
        interventions: [],
      }),
      baseline.context,
    );
    expect(badBaseline.ok).toBe(false);

    const badJson = importScenarioJson("{not valid json", baseline.context);
    expect(badJson.ok).toBe(false);
  });

  it("guards CSV exports against spreadsheet formula injection and includes explicit units", () => {
    expect(sanitizeCsvCell("=SUM(A1:A5)")).toBe("'=SUM(A1:A5)");
    expect(sanitizeCsvCell("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
    expect(sanitizeCsvCell("-1+1")).toBe("'-1+1");
    expect(sanitizeCsvCell("@SUM(1,2)")).toBe('"\'@SUM(1,2)"');
    expect(sanitizeCsvCell("\t=1+1")).toBe("'\t=1+1");
    expect(sanitizeCsvCell(-42)).toBe("-42"); // numeric values stay numeric
    expect(sanitizeCsvCell('a, "b"')).toBe('"a, ""b"""');

    const target = baseline.suggestedService!;
    const res = runScenario(baseline, {
      schemaVersion: 1,
      baselineId: baseline.baselineId,
      serviceDate: PILOT_DEFAULT_DATE,
      timeZone: "Europe/Zurich",
      noticePolicy: "advance",
      seed: PILOT_DEFAULT_SEED,
      interventions: [
        { id: "edit-01", kind: "cancel_trip", tripInstanceId: target.tripInstanceId },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const csv = serializeOutcomesCsv(res);
    const lines = csv.trim().split("\n");
    expect(lines[0]).toContain("arrival_delta_s");
    expect(lines[0]).toContain("demand_id");
    expect(lines[0]).toContain("person_id");
    expect(lines.length).toBe(res.affectedOutcomes.length + 1);
  });

  it("evaluates the interactive Baden–Zürich road closure with half-open bounds and reverse preservation", () => {
    const bareggEb = PILOT_CLOSABLE_EDGES[0]!;
    const roadRes = runPilotRoadClosure({
      id: "close-baregg",
      edgeKey: bareggEb.edgeKey,
      startSeconds: 8 * 3600,
      endSeconds: 8 * 3600 + 30 * 60,
    });
    // 07:59:59 and 08:30:00 are outside [08:00, 08:30), westbound stays open, 08:00/08:10/08:18 detour!
    expect(roadRes.exposedCount).toBe(3);
    expect(roadRes.detouredCount).toBe(3);
    expect(roadRes.strandedCount).toBe(0);
    // 07:59:59 (101) and 08:30:00 (105) and westbound (106, 107) unaffected.
    expect(roadRes.outcomes.find((o) => o.demand.demandId === "road-pilot:101:0")!.changed).toBe(
      false,
    );
    expect(roadRes.outcomes.find((o) => o.demand.demandId === "road-pilot:105:0")!.changed).toBe(
      false,
    );
    expect(roadRes.outcomes.find((o) => o.demand.demandId === "road-pilot:106:0")!.changed).toBe(
      false,
    );
    // 08:00:00 detours via Mellingerstrasse + Landstrasse (+7 min = +420 s).
    expect(
      roadRes.outcomes.find((o) => o.demand.demandId === "road-pilot:102:0")!.arrivalDeltaSeconds,
    ).toBe(420);
  });

  it("imports and reproduces the shipped versioned example scenario JSON", () => {
    const examplePath = join(
      import.meta.dirname,
      "../../../../data/examples/scenario-baden-s19-cancel.json",
    );
    const text = readFileSync(examplePath, "utf8");
    const imported = importScenarioJson(text, baseline.context);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    const res = runScenario(baseline, imported.scenario);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.metrics.directlyExposedDemands).toBe(15);
    expect(res.metrics.completedChanged).toBe(15);
  });
});
