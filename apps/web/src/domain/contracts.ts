/**
 * Runtime contracts for the files the geo pipeline publishes.
 * The Python side lives in `pipelines/geo/src/atlas_geo/contracts.py`.
 */
import { z } from "zod";

export const classificationSchema = z.enum(["official", "community", "derived", "synthetic"]);

const position = z.tuple([z.number(), z.number()]);
const bbox = z.tuple([z.number(), z.number(), z.number(), z.number()]);

export const entitySchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["country", "canton", "municipality", "station", "waterbody", "road"]),
  name: z.string().min(1),
  aliases: z.array(z.string()).default([]),
  parentId: z.string().optional(),
  officialCode: z.string().optional(),
  datasetId: z.string(),
  sourceFeatureId: z.string().optional(),
  classification: classificationSchema.default("official"),
  bbox,
  center: position,
  abbreviation: z.string().optional(),
  population: z.number().int().optional(),
  areaKm2: z.number().optional(),
  lakeAreaKm2: z.number().optional(),
  densityPerKm2: z.number().optional(),
  municipalityCount: z.number().int().optional(),
  modes: z.array(z.string()).optional(),
  operator: z.string().optional(),
  passengers: z.object({ perDay: z.number().int(), year: z.number().int() }).optional(),
  roadClass: z.string().optional(),
  lengthKm: z.number().optional(),
});

export const entityIndexSchema = z.object({
  schemaVersion: z.literal("1.0"),
  entities: z.array(entitySchema),
});

export const datasetSchema = z.object({
  id: z.string(),
  title: z.string(),
  publisher: z.string(),
  sourceUrl: z.url(),
  license: z.string(),
  licenseUrl: z.url(),
  attribution: z.string(),
  classification: classificationSchema,
  version: z.string(),
  referenceDate: z.iso.date(),
  retrievedAt: z.iso.date(),
  sourceCrs: z.string().nullable(),
  coverage: z.string(),
  limitations: z.array(z.string()),
  sha256: z.string(),
});

export const layerInfoSchema = z.object({
  id: z.string(),
  tileset: z.string(),
  geometry: z.enum(["polygon", "line", "point"]),
  featureCount: z.number().int(),
  datasetIds: z.array(z.string()),
  minZoom: z.number(),
  maxZoom: z.number(),
  transformations: z.array(z.string()),
});

export const catalogSchema = z.object({
  schemaVersion: z.literal("1.0"),
  profile: z.enum(["switzerland", "fixture"]),
  bounds: bbox,
  populationDate: z.iso.date(),
  datasets: z.array(datasetSchema),
  layers: z.array(layerInfoSchema),
  artifacts: z.array(
    z.object({ path: z.string(), format: z.string(), sizeBytes: z.number(), sha256: z.string() }),
  ),
});

/**
 * Features that exist only in the map tiles. They are selectable, but not searchable, because
 * listing 25,000 bus stops would triple the index every visitor downloads.
 */
export const railSegmentSchema = z.object({
  id: z.string().startsWith("rail:"),
  /** Missing where the source references a node far away from the line. */
  from_name: z.string().optional(),
  to_name: z.string().optional(),
  operator: z.string().optional(),
  operator_code: z.string(),
  gauge: z.string(),
  electrification: z.string(),
  tracks: z.number().int(),
  length_km: z.number(),
  network: z.enum(["rail", "tram", "metro"]),
});

export const stopSchema = z.object({
  id: z.string().startsWith("stop:"),
  name: z.string(),
  modes: z.string(),
  operator: z.string().optional(),
  municipality: z.string().optional(),
});

export const TRANSIT_MODES = ["rail", "tram", "bus", "ferry", "cableway"] as const;
export type TransitMode = (typeof TRANSIT_MODES)[number];

/** Scheduled trips per service day. Every trip falls into exactly one group. */
const dailyTrips = z.object({
  complete: z.array(z.number().int()),
  partial: z.array(z.number().int()),
  unmapped: z.array(z.number().int()),
  onRequest: z.array(z.number().int()),
});

export const transitModeSchema = z.object({
  mode: z.enum(TRANSIT_MODES),
  path: z.string(),
  trips: z.number().int(),
  patterns: z.number().int(),
  legs: z.number().int(),
  stopPairs: z.number().int(),
  stopPairsWithPath: z.number().int(),
  headwayTripsExcluded: z.number().int(),
  pathDatasetIds: z.array(z.string()),
  pathMethod: z.string(),
  daily: dailyTrips,
});

export const transitManifestSchema = z.object({
  schemaVersion: z.literal("1.0"),
  datasetId: z.string(),
  feedVersion: z.string(),
  timezone: z.string(),
  firstDate: z.iso.date(),
  lastDate: z.iso.date(),
  latestMinute: z.number().int(),
  modes: z.array(transitModeSchema),
});

export type TransitManifest = z.infer<typeof transitManifestSchema>;
export type TransitModeInfo = z.infer<typeof transitModeSchema>;

export type Classification = z.infer<typeof classificationSchema>;
export type Entity = z.infer<typeof entitySchema>;
export type EntityKind = Entity["kind"];
export type Dataset = z.infer<typeof datasetSchema>;
export type Catalog = z.infer<typeof catalogSchema>;
export type RailSegment = z.infer<typeof railSegmentSchema>;
export type Stop = z.infer<typeof stopSchema>;
export type BBox = Entity["bbox"];

/** Anything that can be selected on the map. */
export type Selection =
  | { kind: "entity"; id: string }
  | { kind: "rail_segment"; segment: RailSegment }
  | { kind: "stop"; stop: Stop }
  /** One trip on one service day. Rows are only valid together with the feed version. */
  | { kind: "trip"; mode: TransitMode; trip: number; day: number };

export function selectionId(selection: Selection): string {
  switch (selection.kind) {
    case "entity":
      return selection.id;
    case "rail_segment":
      return selection.segment.id;
    case "stop":
      return selection.stop.id;
    case "trip":
      return `trip:${selection.mode}/${selection.trip}/${selection.day}`;
  }
}
