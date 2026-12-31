/**
 * Versioned scenario JSON export/import round trip and formula-safe CSV exports (WP 10).
 *
 * Pure module: treats JSON as inert local data, guards spreadsheet CSV exports against formula
 * interpretation (`=`, `+`, `-`, `@`, tab, CR) and uses opaque IDs with explicit units.
 */
import type { PilotRoadScenarioResult } from "./pilotRoads";
import type { ScenarioResult } from "./replan";
import {
  parseScenarioJson,
  SCENARIO_SCHEMA_VERSION,
  type BaselineContext,
  type ScenarioDefinition,
  type ValidationResult,
} from "./schema";

export type ExportedScenarioBundle = {
  readonly bundleVersion: 1;
  readonly scenario: ScenarioDefinition;
  readonly provenance: ScenarioResult["experiment"];
  readonly summary: {
    readonly totalDemands: number;
    readonly directlyExposedDemands: number;
    readonly changedDemands: number;
    readonly completedBoth: number;
    readonly lostCompletion: number;
    readonly unresolved: number;
    readonly missedBaselineTransfers: number;
    readonly arrivalMeanSeconds: number | null;
    readonly arrivalMedianSeconds: number | null;
    readonly arrivalP95Seconds: number | null;
    readonly totalSignedPersonMinutes: number;
  };
  readonly roadSummary?: {
    readonly edgeKey: string;
    readonly startSeconds: number;
    readonly endSeconds: number;
    readonly exposedCars: number;
    readonly detouredCars: number;
    readonly strandedCars: number;
    readonly totalCarMinutesDelta: number;
    readonly totalCarKmDelta: number;
  };
};

/**
 * Serializes a scenario definition together with provenance and summary metrics for local export.
 * Never exports private raw inputs or restricted datasets.
 */
export function serializeScenarioBundle(
  result: ScenarioResult,
  roadResult?: PilotRoadScenarioResult | null,
): string {
  const m = result.metrics;
  const bundle: ExportedScenarioBundle = {
    bundleVersion: SCENARIO_SCHEMA_VERSION,
    scenario: result.scenario,
    provenance: result.experiment,
    summary: {
      totalDemands: m.totalDemands,
      directlyExposedDemands: m.directlyExposedDemands,
      changedDemands: m.changedDemands,
      completedBoth: m.completedBoth,
      lostCompletion: m.lostCompletion,
      unresolved: m.unresolved,
      missedBaselineTransfers: m.missedBaselineTransfers,
      arrivalMeanSeconds: m.arrivalDelta.meanSeconds,
      arrivalMedianSeconds: m.arrivalDelta.medianSeconds,
      arrivalP95Seconds: m.arrivalDelta.p95Seconds,
      totalSignedPersonMinutes: m.arrivalDelta.totalPersonMinutes,
    },
    ...(roadResult
      ? {
          roadSummary: {
            edgeKey: roadResult.closure.edgeKey,
            startSeconds: roadResult.closure.startSeconds,
            endSeconds: roadResult.closure.endSeconds,
            exposedCars: roadResult.exposedCount,
            detouredCars: roadResult.detouredCount,
            strandedCars: roadResult.strandedCount,
            totalCarMinutesDelta: roadResult.totalCarMinutesDelta,
            totalCarKmDelta: roadResult.totalCarKmDelta,
          },
        }
      : {}),
  };
  return `${JSON.stringify(bundle, null, 2)}\n`;
}

/**
 * Imports either a bare `ScenarioDefinition` JSON or an `ExportedScenarioBundle` JSON, validates
 * it strictly against the installed `BaselineContext`, and rejects stale/invalid payloads with
 * field-level issues.
 */
export function importScenarioJson(text: string, context: BaselineContext): ValidationResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      issues: [
        {
          path: "",
          message: `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    };
  }
  if (raw && typeof raw === "object" && "scenario" in raw && !("schemaVersion" in raw)) {
    return parseScenarioJson(JSON.stringify(raw.scenario), context);
  }
  return parseScenarioJson(text, context);
}

/**
 * Guards spreadsheet CSV cells against formula injection (OWASP CSV injection): any string cell
 * beginning with `=`, `+`, `-`, `@`, `\t`, or `\r` is prefixed with a leading single quote `'`.
 * Numeric values are preserved cleanly as numbers.
 */
export function sanitizeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "true" : "false";
  let safe = value;
  if (/^[=+\-@\t\r]/.test(safe)) {
    safe = `'${safe}`;
  }
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

export function csvRow(cells: readonly (string | number | boolean | null | undefined)[]): string {
  return cells.map(sanitizeCsvCell).join(",");
}

/**
 * Exports paired scenario outcomes and summary metrics as a formula-safe CSV with opaque IDs and
 * explicit units in column headers (usable directly in v0.7.0 analytics).
 */
export function serializeOutcomesCsv(
  result: ScenarioResult,
  roadResult?: PilotRoadScenarioResult | null,
): string {
  if (roadResult) {
    const lines = [
      csvRow([
        "scenario_id",
        "baseline_id",
        "service_date",
        "demand_id",
        "person_id",
        "mode",
        "directly_exposed",
        "changed",
        "baseline_elapsed_s",
        "scenario_elapsed_s",
        "arrival_delta_s",
        "distance_delta_m",
        "explanation",
      ]),
    ];
    for (const o of roadResult.outcomes) {
      lines.push(
        csvRow([
          result.canonicalKey,
          result.baselineId,
          result.serviceDate,
          o.demand.demandId,
          o.demand.person,
          "car",
          o.directlyExposed,
          o.changed,
          o.baseline?.elapsedSeconds ?? null,
          o.scenario?.elapsedSeconds ?? null,
          o.arrivalDeltaSeconds,
          o.distanceDeltaMetres,
          o.explanation,
        ]),
      );
    }
    return `${lines.join("\n")}\n`;
  }

  const lines = [
    csvRow([
      "scenario_id",
      "baseline_id",
      "service_date",
      "planner_version",
      "coverage",
      "demand_id",
      "person_id",
      "weight",
      "origin_bfs",
      "destination_bfs",
      "partition",
      "directly_exposed",
      "indirectly_affected",
      "changed",
      "baseline_mode",
      "scenario_mode",
      "arrival_delta_s",
      "elapsed_delta_s",
      "wait_delta_s",
      "transfer_status",
      "explanation",
    ]),
  ];
  for (const o of result.affectedOutcomes) {
    lines.push(
      csvRow([
        result.canonicalKey,
        result.baselineId,
        result.serviceDate,
        result.experiment.plannerVersion,
        o.coverage,
        o.demand.demandId,
        o.demand.person,
        Number(o.demand.weight.toFixed(2)),
        o.demand.originBfs,
        o.demand.destinationBfs,
        o.partition,
        o.directlyExposed,
        o.indirectlyAffected,
        o.changed,
        o.baselineMode,
        o.scenarioMode,
        o.arrivalDeltaSeconds,
        o.elapsedDeltaSeconds,
        o.waitDeltaSeconds,
        o.transfer.status,
        o.explanation,
      ]),
    );
  }
  return `${lines.join("\n")}\n`;
}
