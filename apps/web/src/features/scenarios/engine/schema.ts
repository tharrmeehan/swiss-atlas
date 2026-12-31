/**
 * Scenario definition contract, runtime validation and canonical computation identity.
 *
 * Pure module: no React, no MapLibre, no side effects.
 */
import { z } from "zod";
import type { TransitMode } from "../../../domain/contracts";

export const SCENARIO_SCHEMA_VERSION = 1;
export const PLANNER_VERSION = "0.6.0";
export const MAX_SCENARIO_BYTES = 256 * 1024;
export const MAX_INTERVENTIONS = 32;
/** Largest allowed custom delay in seconds (6 hours). */
export const MAX_DELAY_SECONDS = 6 * 3600;
/** Minutes in a service day including overnight spillover (36 hours). */
export const MAX_WINDOW_SECONDS = 36 * 3600;

const finiteInt = (label: string) =>
  z
    .number({ error: `${label} must be a number` })
    .refine(Number.isFinite, `${label} must be finite`)
    .refine(Number.isInteger, `${label} must be a whole number`);

const nonEmptyId = (label: string) =>
  z
    .string({ error: `${label} must be a string` })
    .trim()
    .min(1, `${label} is required`)
    .max(160, `${label} is too long`);

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "serviceDate must be YYYY-MM-DD")
  .refine((value) => {
    const [y = 0, m = 0, d = 0] = value.split("-").map(Number);
    const parsed = new Date(Date.UTC(y, m - 1, d));
    return (
      parsed.getUTCFullYear() === y && parsed.getUTCMonth() === m - 1 && parsed.getUTCDate() === d
    );
  }, "serviceDate must be a valid calendar date");

export const cancelTripInterventionSchema = z
  .object({
    id: nonEmptyId("intervention id"),
    kind: z.literal("cancel_trip"),
    tripInstanceId: nonEmptyId("tripInstanceId"),
  })
  .strict();

export const delayTripInterventionSchema = z
  .object({
    id: nonEmptyId("intervention id"),
    kind: z.literal("delay_trip"),
    tripInstanceId: nonEmptyId("tripInstanceId"),
    fromStopSequence: finiteInt("fromStopSequence").min(0, "fromStopSequence must be >= 0"),
    delaySeconds: finiteInt("delaySeconds")
      .min(1, "delaySeconds must be > 0")
      .max(MAX_DELAY_SECONDS, `delaySeconds must be <= ${MAX_DELAY_SECONDS}`),
  })
  .strict();

export const closeRoadInterventionSchema = z
  .object({
    id: nonEmptyId("intervention id"),
    kind: z.literal("close_road"),
    edgeKey: nonEmptyId("edgeKey"),
    startSeconds: finiteInt("startSeconds")
      .min(0, "startSeconds must be >= 0")
      .max(MAX_WINDOW_SECONDS, "startSeconds out of range"),
    endSeconds: finiteInt("endSeconds")
      .min(1, "endSeconds must be > 0")
      .max(MAX_WINDOW_SECONDS, "endSeconds out of range"),
  })
  .strict()
  .refine((item) => item.endSeconds > item.startSeconds, {
    error: "endSeconds must be strictly greater than startSeconds",
    path: ["endSeconds"],
  });

export const addTripInterventionSchema = z
  .object({
    id: nonEmptyId("intervention id"),
    kind: z.literal("add_trip"),
    templateTripInstanceId: nonEmptyId("templateTripInstanceId"),
    newTripInstanceId: nonEmptyId("newTripInstanceId"),
    departureShiftSeconds: finiteInt("departureShiftSeconds")
      .min(-MAX_DELAY_SECONDS, `departureShiftSeconds must be >= ${-MAX_DELAY_SECONDS}`)
      .max(MAX_DELAY_SECONDS, `departureShiftSeconds must be <= ${MAX_DELAY_SECONDS}`)
      .refine((v) => v !== 0, "departureShiftSeconds must be non-zero"),
    label: z.string().trim().max(80).optional(),
  })
  .strict();

export const reduceCommuteDemandInterventionSchema = z
  .object({
    id: nonEmptyId("intervention id"),
    kind: z.literal("reduce_commute_demand"),
    fraction: z
      .number({ error: "fraction must be a number" })
      .refine(Number.isFinite, "fraction must be finite")
      .gt(0, "fraction must be > 0")
      .lte(1, "fraction must be <= 1"),
    purposeFilter: z.enum(["work", "work_and_education"]).optional(),
  })
  .strict();

export const interventionSchema = z.discriminatedUnion("kind", [
  cancelTripInterventionSchema,
  delayTripInterventionSchema,
  closeRoadInterventionSchema,
  addTripInterventionSchema,
  reduceCommuteDemandInterventionSchema,
]);

export type CancelTripIntervention = z.infer<typeof cancelTripInterventionSchema>;
export type DelayTripIntervention = z.infer<typeof delayTripInterventionSchema>;
export type CloseRoadIntervention = z.infer<typeof closeRoadInterventionSchema>;
export type AddTripIntervention = z.infer<typeof addTripInterventionSchema>;
export type ReduceCommuteDemandIntervention = z.infer<typeof reduceCommuteDemandInterventionSchema>;
export type Intervention = z.infer<typeof interventionSchema>;

export const scenarioDefinitionSchema = z
  .object({
    schemaVersion: z.literal(SCENARIO_SCHEMA_VERSION, {
      error: `Unsupported schemaVersion; expected ${SCENARIO_SCHEMA_VERSION}`,
    }),
    baselineId: nonEmptyId("baselineId"),
    serviceDate: isoDate,
    timeZone: z.literal("Europe/Zurich", {
      error: 'timeZone must be "Europe/Zurich"',
    }),
    noticePolicy: z.literal("advance", {
      error: 'noticePolicy must be "advance"',
    }),
    seed: finiteInt("seed").min(0, "seed must be non-negative"),
    /** Display label only; excluded from computation identity. */
    title: z.string().max(160).optional(),
    interventions: z
      .array(interventionSchema)
      .max(MAX_INTERVENTIONS, `At most ${MAX_INTERVENTIONS} interventions are allowed`),
  })
  .strict();

export type ScenarioDefinition = z.infer<typeof scenarioDefinitionSchema>;

/** Canonical trip instance identifier: `<feedVersion>:<mode>:<trip>:<serviceDate>`. */
export type ParsedTripInstanceId = {
  feedVersion: string;
  mode: TransitMode;
  trip: number;
  serviceDate: string;
};

const MODES = new Set<string>(["rail", "tram", "bus", "ferry", "cableway"]);

export function formatTripInstanceId(
  feedVersion: string,
  mode: TransitMode,
  trip: number,
  serviceDate: string,
): string {
  return `${feedVersion}:${mode}:${trip}:${serviceDate}`;
}

export function parseTripInstanceId(id: string): ParsedTripInstanceId | null {
  const parts = id.split(":");
  if (parts.length !== 4) return null;
  const [feedVersion, mode, rawTrip, serviceDate] = parts;
  if (!feedVersion || !mode || !MODES.has(mode) || !rawTrip || !serviceDate) return null;
  if (!/^\d+$/.test(rawTrip)) return null;
  if (!isoDate.safeParse(serviceDate).success) return null;
  return {
    feedVersion,
    mode: mode as TransitMode,
    trip: Number(rawTrip),
    serviceDate,
  };
}

/** Compatibility context of the installed baseline against which a scenario is validated. */
export type BaselineContext = {
  readonly baselineId: string;
  readonly feedVersion: string;
  readonly populationBuildId: string;
  readonly pilotScope: string;
  readonly firstDate: string;
  readonly lastDate: string;
  readonly plannerVersion: string;
  readonly validTripInstanceIds?: ReadonlySet<string>;
  readonly validEdgeKeys?: ReadonlySet<string>;
};

export type ValidationIssue = {
  readonly path: string;
  readonly message: string;
};

export type ValidationResult =
  | { readonly ok: true; readonly scenario: ScenarioDefinition; readonly canonicalKey: string }
  | { readonly ok: false; readonly issues: readonly ValidationIssue[] };

/**
 * Validates a parsed or raw JSON scenario definition against schema rules, compatibility with the
 * installed baseline, target uniqueness and known entity IDs.
 */
export function validateScenario(
  input: unknown,
  context: BaselineContext,
  rawByteLength?: number,
): ValidationResult {
  if (rawByteLength !== undefined && rawByteLength > MAX_SCENARIO_BYTES) {
    return {
      ok: false,
      issues: [
        {
          path: "",
          message: `Scenario payload (${rawByteLength} bytes) exceeds ${MAX_SCENARIO_BYTES}-byte limit`,
        },
      ],
    };
  }
  const parsed = scenarioDefinitionSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    };
  }
  const scenario = parsed.data;
  const issues: ValidationIssue[] = [];

  if (scenario.baselineId !== context.baselineId) {
    issues.push({
      path: "baselineId",
      message: `Baseline mismatch: scenario expects "${scenario.baselineId}", installed baseline is "${context.baselineId}"`,
    });
  }
  if (scenario.serviceDate < context.firstDate || scenario.serviceDate > context.lastDate) {
    issues.push({
      path: "serviceDate",
      message: `Service date ${scenario.serviceDate} lies outside timetable validity (${context.firstDate} to ${context.lastDate})`,
    });
  }

  const seenIds = new Set<string>();
  const seenTargets = new Set<string>();
  const roadWindowsByEdge = new Map<string, { start: number; end: number }[]>();
  scenario.interventions.forEach((edit, index) => {
    const base = `interventions.${index}`;
    if (seenIds.has(edit.id)) {
      issues.push({ path: `${base}.id`, message: `Duplicate intervention id "${edit.id}"` });
    }
    seenIds.add(edit.id);

    const target = targetKey(edit);
    if (seenTargets.has(target)) {
      issues.push({
        path: base,
        message: `Duplicate or overlapping target "${target}"`,
      });
    }
    seenTargets.add(target);

    if (edit.kind === "cancel_trip" || edit.kind === "delay_trip") {
      const ref = parseTripInstanceId(edit.tripInstanceId);
      if (!ref) {
        issues.push({
          path: `${base}.tripInstanceId`,
          message: `Invalid tripInstanceId "${edit.tripInstanceId}" (expected feedVersion:mode:trip:YYYY-MM-DD)`,
        });
      } else {
        if (ref.feedVersion !== context.feedVersion) {
          issues.push({
            path: `${base}.tripInstanceId`,
            message: `Stale feed version "${ref.feedVersion}"; installed timetable is "${context.feedVersion}"`,
          });
        }
        if (ref.serviceDate !== scenario.serviceDate) {
          issues.push({
            path: `${base}.tripInstanceId`,
            message: `Trip serviceDate "${ref.serviceDate}" does not match scenario serviceDate "${scenario.serviceDate}"`,
          });
        }
        if (
          context.validTripInstanceIds &&
          !context.validTripInstanceIds.has(edit.tripInstanceId)
        ) {
          issues.push({
            path: `${base}.tripInstanceId`,
            message: `Trip "${edit.tripInstanceId}" does not exist or does not run on ${scenario.serviceDate}`,
          });
        }
      }
    } else if (edit.kind === "add_trip") {
      const ref = parseTripInstanceId(edit.templateTripInstanceId);
      if (!ref) {
        issues.push({
          path: `${base}.templateTripInstanceId`,
          message: `Invalid templateTripInstanceId "${edit.templateTripInstanceId}"`,
        });
      } else {
        if (ref.feedVersion !== context.feedVersion) {
          issues.push({
            path: `${base}.templateTripInstanceId`,
            message: `Stale feed version "${ref.feedVersion}"; installed timetable is "${context.feedVersion}"`,
          });
        }
        if (ref.serviceDate !== scenario.serviceDate) {
          issues.push({
            path: `${base}.templateTripInstanceId`,
            message: `Template serviceDate "${ref.serviceDate}" does not match scenario serviceDate "${scenario.serviceDate}"`,
          });
        }
        if (
          context.validTripInstanceIds &&
          !context.validTripInstanceIds.has(edit.templateTripInstanceId)
        ) {
          issues.push({
            path: `${base}.templateTripInstanceId`,
            message: `Template trip "${edit.templateTripInstanceId}" does not exist or does not run on ${scenario.serviceDate}`,
          });
        }
      }
      if (context.validTripInstanceIds?.has(edit.newTripInstanceId)) {
        issues.push({
          path: `${base}.newTripInstanceId`,
          message: `Hypothetical trip ID "${edit.newTripInstanceId}" collides with an existing scheduled trip`,
        });
      }
    } else if (edit.kind === "close_road") {
      if (context.validEdgeKeys && !context.validEdgeKeys.has(edit.edgeKey)) {
        issues.push({
          path: `${base}.edgeKey`,
          message: `Unknown directed road edge "${edit.edgeKey}"`,
        });
      }
      const existing = roadWindowsByEdge.get(edit.edgeKey) ?? [];
      if (existing.some((w) => edit.startSeconds < w.end && w.start < edit.endSeconds)) {
        issues.push({
          path: base,
          message: `Overlapping closure window on directed edge "${edit.edgeKey}"`,
        });
      }
      existing.push({ start: edit.startSeconds, end: edit.endSeconds });
      roadWindowsByEdge.set(edit.edgeKey, existing);
    }
  });

  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    scenario,
    canonicalKey: canonicalScenarioKey(scenario, context),
  };
}

/** Parses raw JSON text safely as inert local data and validates it. */
export function parseScenarioJson(text: string, context: BaselineContext): ValidationResult {
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > MAX_SCENARIO_BYTES) {
    return {
      ok: false,
      issues: [
        {
          path: "",
          message: `Scenario file (${bytes} bytes) exceeds ${MAX_SCENARIO_BYTES}-byte limit`,
        },
      ],
    };
  }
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
  return validateScenario(raw, context, bytes);
}

function targetKey(edit: Intervention): string {
  switch (edit.kind) {
    case "cancel_trip":
    case "delay_trip":
      return `trip:${edit.tripInstanceId}`;
    case "close_road":
      return `road:${edit.edgeKey}:${edit.startSeconds}-${edit.endSeconds}`;
    case "add_trip":
      return `add_trip:${edit.newTripInstanceId}`;
    case "reduce_commute_demand":
      return "demand:reduce_commute_demand";
  }
}

function canonicalEdit(edit: Intervention): string {
  switch (edit.kind) {
    case "cancel_trip":
      return JSON.stringify({ kind: edit.kind, tripInstanceId: edit.tripInstanceId });
    case "delay_trip":
      return JSON.stringify({
        delaySeconds: edit.delaySeconds,
        fromStopSequence: edit.fromStopSequence,
        kind: edit.kind,
        tripInstanceId: edit.tripInstanceId,
      });
    case "close_road":
      return JSON.stringify({
        edgeKey: edit.edgeKey,
        endSeconds: edit.endSeconds,
        kind: edit.kind,
        startSeconds: edit.startSeconds,
      });
    case "add_trip":
      return JSON.stringify({
        departureShiftSeconds: edit.departureShiftSeconds,
        kind: edit.kind,
        newTripInstanceId: edit.newTripInstanceId,
        templateTripInstanceId: edit.templateTripInstanceId,
      });
    case "reduce_commute_demand":
      return JSON.stringify({
        fraction: edit.fraction,
        kind: edit.kind,
        purposeFilter: edit.purposeFilter ?? "work",
      });
  }
}

/**
 * Deterministic canonical identity for caching and equality checks.
 * Excludes `title`, timestamps, UI state and intervention IDs, and sorts commuting edits so
 * semantically identical inputs always produce the same key and FNV-1a digest.
 */
export function canonicalScenarioKey(
  scenario: ScenarioDefinition,
  context: Pick<
    BaselineContext,
    "baselineId" | "feedVersion" | "populationBuildId" | "pilotScope" | "plannerVersion"
  >,
): string {
  const edits = scenario.interventions.map(canonicalEdit).sort();
  const payload = JSON.stringify({
    baselineId: context.baselineId,
    edits,
    feedVersion: context.feedVersion,
    noticePolicy: scenario.noticePolicy,
    pilotScope: context.pilotScope,
    plannerVersion: context.plannerVersion,
    populationBuildId: context.populationBuildId,
    schemaVersion: scenario.schemaVersion,
    seed: scenario.seed,
    serviceDate: scenario.serviceDate,
    timeZone: scenario.timeZone,
  });
  return `scn-${fnv1aHex(payload)}`;
}

export function fnv1aHex(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  // Second pass with reversed bytes for 64-bit collision resistance.
  let hi = 0x84222325;
  for (let i = text.length - 1; i >= 0; i--) {
    hi ^= text.charCodeAt(i);
    hi = Math.imul(hi, 0x01000193);
  }
  return `${(hi >>> 0).toString(16).padStart(8, "0")}${(hash >>> 0).toString(16).padStart(8, "0")}`;
}
