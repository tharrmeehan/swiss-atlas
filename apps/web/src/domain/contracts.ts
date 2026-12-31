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

/** Every kind `adapters/tlm3d.py` publishes in the tiles. */
export const STREET_KINDS = [
  "motorway",
  "expressway",
  "ramp",
  "service",
  "wide",
  "medium",
  "street",
  "narrow",
  "square",
  "connector",
  "provisional",
  "track",
  "path",
  "unmarked",
] as const;

/** A mapped street or path. Its number in the tiles is only valid for one edition of them. */
export const streetSchema = z.object({
  id: z.number().int(),
  kind: z.enum(STREET_KINDS),
  name: z.string().optional(),
  importance: z.enum(["motorway", "through", "link"]).optional(),
  structure: z
    .enum(["bridge", "dam", "gallery", "stairs", "tunnel", "underpass", "ford", "building"])
    .optional(),
  surface: z.enum(["hard", "natural"]).optional(),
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

const hexColor = z.string().regex(/^#[0-9a-f]{6}$/);

export const COLOR_AUTHORITIES = ["official", "community"] as const;
export type ColorAuthority = (typeof COLOR_AUTHORITIES)[number];

/** Colours exactly as published. Missing values are not published. */
export const lineColorSchema = z.object({
  background: hexColor,
  text: hexColor.optional(),
  border: hexColor.optional(),
  datasetId: z.string(),
  record: z.string(),
  authority: z.enum(COLOR_AUTHORITIES),
  /** Through a journey both files list under one id, or through operator, label and region. */
  matchedBy: z.enum(["journey", "operator_line"]),
  /** `shared`: the source uses the pair for many lines, so it marks a network or an operator. */
  scope: z.enum(["line", "shared"]),
});

export const transitLineSchema = z
  .object({
    id: z.string().min(1),
    /** Number in the national line directory, where the timetable states it. */
    slnid: z.string().optional(),
    label: z.string(),
    mode: z.enum(TRANSIT_MODES),
    category: z.string(),
    agency: z.string(),
    /** First and last stop of its most frequent journey. Tells lines with one name apart. */
    ends: z.tuple([z.string(), z.string()]),
    routes: z.array(z.string()).min(1),
    color: lineColorSchema.optional(),
    gap: z.enum(["not_published", "ambiguous", "conflict"]).optional(),
  })
  .refine((line) => (line.color === undefined) !== (line.gap === undefined), {
    error: "a line has either a colour or a reason for its absence",
  });

/** Published colours of the lines of one edition of the timetable. */
export const colorRegistrySchema = z.object({
  schemaVersion: z.literal("1.0"),
  timetableDatasetId: z.string(),
  /** Routes are only valid together with this edition. */
  feedVersion: z.string(),
  sources: z.array(
    z.object({
      datasetId: z.string(),
      version: z.string(),
      authority: z.enum(COLOR_AUTHORITIES),
      matchedBy: z.enum(["journey", "operator_line"]),
      rank: z.number().int(),
      firstDate: z.iso.date().optional(),
      lastDate: z.iso.date().optional(),
      records: z.number().int(),
      recordsWithColor: z.number().int(),
      recordsWithText: z.number().int(),
      recordsUsed: z.number().int(),
      journeys: z.number().int().optional(),
      journeysInTimetable: z.number().int().optional(),
      rejected: z.record(z.string(), z.number().int()),
    }),
  ),
  lines: z.array(transitLineSchema),
  /** Without `authority`: lines, routes and trips without a published colour. */
  coverage: z.array(
    z.object({
      mode: z.enum(TRANSIT_MODES),
      authority: z.enum(COLOR_AUTHORITIES).optional(),
      lines: z.number().int(),
      routes: z.number().int(),
      trips: z.number().int(),
    }),
  ),
});

const measureGroup = z.enum(["fitted", "compared", "derived"]);

export const ACTIVITIES = ["home", "work", "education", "errand", "leisure"] as const;
export type Activity = (typeof ACTIVITIES)[number];

export const ROLES = [
  "young_child",
  "pupil",
  "student",
  "working_student",
  "commuter",
  "other_worker",
  "not_working",
] as const;
export type Role = (typeof ROLES)[number];

/** Describes the fictional population. Its records are not people. */
export const populationManifestSchema = z.object({
  schemaVersion: z.literal("1.0"),
  path: z.string(),
  modelVersion: z.string(),
  buildId: z.string(),
  seed: z.string(),
  classification: z.literal("synthetic"),
  profile: z.enum(["switzerland", "fixture"]),
  geographyDatasetId: z.string(),
  geographyVersion: z.string(),
  populationDate: z.iso.date(),
  /** The model covers Monday to Friday except these dates. */
  excludedDates: z.array(z.iso.date()),
  /** Everybody in the model. The file holds a weighted sample of them. */
  modelledHouseholds: z.number().int(),
  modelledResidents: z.number().int(),
  modelledTrips: z.number().int(),
  householdRecords: z.number().int(),
  residentRecords: z.number().int(),
  tripRecords: z.number().int(),
  weightedTrips: z.number().int(),
  weightedResidents: z.number().int(),
  weightedHouseholds: z.number().int(),
  residentsInPrivateHouseholds: z.number().int(),
  officialResidents: z.number().int(),
  ages: z.array(z.string()),
  // The app names every role and activity, so an unknown or reordered one must not pass.
  roles: z.tuple(ROLES.map((role) => z.literal(role)) as [z.ZodLiteral<Role>]),
  activities: z.tuple(ACTIVITIES.map((name) => z.literal(name)) as [z.ZodLiteral<Activity>]),
  datasetIds: z.array(z.string()),
  assumptions: z.array(z.object({ id: z.string(), value: z.string(), note: z.string() })),
  rules: z.array(z.string()),
  measures: z.array(
    z.object({
      id: z.string(),
      group: measureGroup,
      label: z.string(),
      unit: z.enum(["people", "households", "percent", "km", "trips"]),
      model: z.number(),
      reference: z.number().nullable(),
      datasetId: z.string(),
      note: z.string().nullable(),
    }),
  ),
  profiles: z.array(
    z.object({
      id: z.string(),
      group: measureGroup,
      label: z.string(),
      datasetId: z.string(),
      reference: z.array(z.number()).length(24),
      model: z.array(z.number()).length(24),
    }),
  ),
  checkpoints: z.array(
    z.object({
      minute: z.number().int(),
      travelling: z.number().int(),
      byActivity: z.array(z.number().int()),
    }),
  ),
});

export const WALK_STATUSES = ["walked", "too_far", "too_near", "no_place"] as const;
export type WalkStatus = (typeof WALK_STATUSES)[number];

/** Walks of residents of the population. They are some of its trips, not additional ones. */
export const walkManifestSchema = z.object({
  schemaVersion: z.literal("1.0"),
  populationBuildId: z.string(),
  networkDatasetId: z.string(),
  networkVersion: z.string(),
  profileVersion: z.string(),
  seed: z.string(),
  classification: z.literal("synthetic"),
  // The app explains every status, so an unknown or reordered one must not pass.
  statuses: z.tuple(WALK_STATUSES.map((name) => z.literal(name)) as [z.ZodLiteral<WalkStatus>]),
  kinds: z.array(z.string()),
  datasetIds: z.array(z.string()),
  assumptions: z.array(z.object({ id: z.string(), value: z.string(), note: z.string() })),
  rules: z.array(z.string()),
  regions: z.array(
    z.object({
      /** Official commune number. */
      number: z.number().int(),
      path: z.string(),
      bbox,
      /** Middle of the junctions where walks begin and end. */
      center: position,
      residentRecords: z.number().int(),
      walkingRecords: z.number().int(),
      localTrips: z.number().int(),
      byStatus: z.array(z.number().int()).length(WALK_STATUSES.length),
      weightedWalks: z.number().int(),
      ways: z.number().int(),
      linesUsed: z.number().int(),
      distanceM: z.tuple([z.number().int(), z.number().int(), z.number().int()]),
      junctionsUsable: z.number().int(),
      network: z.object({
        lines: z.number().int(),
        nodes: z.number().int(),
        lengthKm: z.number(),
        parts: z.number().int(),
        connectedShare: z.number(),
        connectedShareSettled: z.number(),
        excluded: z.array(z.object({ reason: z.string(), lengthKm: z.number() })),
      }),
      checkpoints: z.array(z.object({ minute: z.number().int(), walking: z.number().int() })),
    }),
  ),
});

export const ROAD_KINDS = [
  "motorway",
  "ramp",
  "expressway",
  "primary",
  "secondary",
  "tertiary",
  "minor",
  "residential",
  "living_street",
] as const;
export type RoadKind = (typeof ROAD_KINDS)[number];

const spread = z.tuple([z.number().int(), z.number().int(), z.number().int()]);

/** Simulated cars of everybody in the population, one by one. */
export const roadManifestSchema = z.object({
  schemaVersion: z.literal("2.0"),
  /** Numbers of segments are only valid together with this id, those of people with the other one. */
  buildId: z.string(),
  populationBuildId: z.string(),
  networkDatasetId: z.string(),
  networkVersion: z.string(),
  networkDigest: z.string(),
  profileVersion: z.string(),
  scenarioVersion: z.string(),
  seed: z.string(),
  classification: z.literal("synthetic"),
  region: z.string(),
  /** Entities whose residents may drive, and how many communes that are. */
  area: z.array(z.string()).min(1),
  communes: z.number().int(),
  bbox,
  center: position,
  // The app names every kind, so an unknown or reordered one must not pass.
  kinds: z.tuple(ROAD_KINDS.map((name) => z.literal(name)) as [z.ZodLiteral<RoadKind>]),
  datasetIds: z.array(z.string()),
  assumptions: z.array(z.object({ id: z.string(), value: z.string(), note: z.string() })),
  rules: z.array(z.string()),
  residents: z.number().int(),
  trips: z.number().int(),
  drives: z.number().int(),
  drivers: z.number().int(),
  cars: z.number().int(),
  carsDriven: z.number().int(),
  householdsWithACar: z.number(),
  householdsWithTwoCars: z.number(),
  traversals: z.number().int(),
  segments: z.number().int(),
  segmentsUsed: z.number().int(),
  vehicleKm: z.number(),
  distanceM: spread,
  driveS: spread,
  network: z.object({
    segments: z.number().int(),
    nodes: z.number().int(),
    lengthKm: z.number(),
    connectedShare: z.number(),
    connectedShareBuiltUp: z.number(),
    limitShare: z.number(),
    blockingPoints: z.number().int(),
    turnRules: z.record(z.string(), z.number().int()),
    excluded: z.array(z.object({ reason: z.string(), lengthKm: z.number() })),
  }),
  /** Drives on a weekday by group, in the model and by the survey. */
  fit: z.array(
    z.object({
      group: z.enum(["purpose", "age", "commune", "region"]),
      label: z.string(),
      model: z.number().int(),
      reference: z.number().int(),
    }),
  ),
  /** All counting stations together. Ratios are model divided by count. */
  comparison: z.object({
    stations: z.number().int(),
    published: z.number().int(),
    totalRatio: z.number(),
    medianRatio: z.number(),
    ratio25: z.number(),
    ratio75: z.number(),
    correlation: z.number(),
    morningRatio: z.number(),
    eveningRatio: z.number(),
  }),
  /** Cars of a weekday in both directions, without lorries. */
  stations: z.array(
    z.object({
      number: z.number().int(),
      name: z.string(),
      road: z.string(),
      edges: z.array(z.number().int()),
      counted: z.number().int(),
      modelled: z.number().int(),
      countedEvening: z.number().int(),
      modelledEvening: z.number().int(),
    }),
  ),
  jams: z.object({
    rounds: z.number().int(),
    roads: z.number().int(),
    drivingH: z.number(),
    waitingH: z.number(),
    drivesWaiting: z.number(),
    medianS: z.number(),
    p95S: z.number(),
    lateFree: z.number(),
    late: z.number(),
    byRound: z.array(z.number()),
  }),
  /** Cars on the road at every minute of the day. */
  course: z.array(z.number().int()).length(1440),
  courseFree: z.array(z.number().int()).length(1440),
  networkPath: z.string(),
  delaysPath: z.string(),
  hours: z.array(
    z.object({
      hour: z.number().int().min(0).max(23),
      drives: z.number().int(),
      cars: z.string(),
      use: z.string(),
    }),
  ),
  /** One file member per commune: where it begins, and the number of its first person. */
  people: z.object({
    path: z.string(),
    offsets: z.array(z.number().int()),
    firstPerson: z.array(z.number().int()),
  }),
  checkpoints: z.array(
    z.object({
      minute: z.number().int(),
      driving: z.number().int(),
      waiting: z.number().int(),
      drivingFree: z.number().int(),
    }),
  ),
  artifacts: z.array(
    z.object({
      path: z.string(),
      format: z.string(),
      sizeBytes: z.number().int(),
      sha256: z.string(),
    }),
  ),
});

export type RoadManifest = z.infer<typeof roadManifestSchema>;
export type RoadPeople = RoadManifest["people"];
export type RoadStation = RoadManifest["stations"][number];

export type WalkManifest = z.infer<typeof walkManifestSchema>;
export type WalkRegionInfo = WalkManifest["regions"][number];
export type Street = z.infer<typeof streetSchema>;

export type PopulationManifest = z.infer<typeof populationManifestSchema>;
export type PopulationMeasure = PopulationManifest["measures"][number];
export type PopulationProfile = PopulationManifest["profiles"][number];

export type TransitManifest = z.infer<typeof transitManifestSchema>;
export type TransitModeInfo = z.infer<typeof transitModeSchema>;

export type LineColor = z.infer<typeof lineColorSchema>;
export type TransitLine = z.infer<typeof transitLineSchema>;
export type ColorRegistry = z.infer<typeof colorRegistrySchema>;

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
  | { kind: "street"; street: Street }
  /** One trip on one service day. Rows are only valid together with the feed version. */
  | { kind: "trip"; mode: TransitMode; trip: number; day: number }
  /** Somebody of the whole fictional population. Only valid together with the id of its build. */
  | { kind: "person"; person: number }
  /** The simulated car of a resident who drives. */
  | { kind: "car"; driver: number }
  /** One direction of a piece of road: twice the segment, plus 1 against its drawing. */
  | { kind: "car_road"; edge: number };

export function selectionId(selection: Selection): string {
  switch (selection.kind) {
    case "entity":
      return selection.id;
    case "rail_segment":
      return selection.segment.id;
    case "stop":
      return selection.stop.id;
    case "street":
      return `street:${selection.street.id}`;
    case "trip":
      return `trip:${selection.mode}/${selection.trip}/${selection.day}`;
    case "person":
      return `person:${selection.person}`;
    case "car":
      return `car:${selection.driver}`;
    case "car_road":
      return `carroad:${selection.edge}`;
  }
}

/** Grams of CO₂ equivalent per kilometre of one mode, with the published figures behind it. */
export const emissionFactorSchema = z.object({
  id: z.string().min(1),
  datasetId: z.string().min(1),
  datasetVersion: z.string().min(1),
  publisher: z.string().min(1),
  sourceUrl: z.url(),
  license: z.string().min(1),
  licenseUrl: z.url(),
  geography: z.string(),
  referenceYear: z.number().int(),
  mode: z.enum(TRANSIT_MODES),
  vehicleClass: z.string(),
  /** Per passenger: the load of the vehicles is already in the figure, so never divide again. */
  basis: z.enum(["passenger_km", "vehicle_km"]),
  gramsPerKm: z.number().positive(),
  unit: z.string(),
  boundary: z.string(),
  gases: z.string(),
  occupancy: z.string(),
  classification: classificationSchema,
  inputs: z.array(
    z.object({ label: z.string(), record: z.string(), value: z.number(), unit: z.string() }),
  ),
  transformation: z.string(),
  limitations: z.array(z.string()),
});

/** Factors of another boundary than the one of the register would make totals meaningless. */
export const emissionRegisterSchema = z
  .object({
    schemaVersion: z.literal("1.0"),
    boundary: z.object({
      id: z.string().min(1),
      label: z.string(),
      includes: z.array(z.string()),
      excludes: z.array(z.string()),
    }),
    factors: z.array(emissionFactorSchema),
  })
  .superRefine(({ boundary, factors }, context) => {
    const seen = new Set<string>();
    factors.forEach((factor, index) => {
      const issue = (field: string, message: string) => {
        context.addIssue({ code: "custom", path: ["factors", index, field], message });
      };
      if (factor.boundary !== boundary.id) issue("boundary", "another boundary than the register");
      if (seen.has(factor.id)) issue("id", "listed twice");
      if (seen.has(`mode:${factor.mode}`)) issue("mode", "more than one factor for this mode");
      seen.add(factor.id);
      seen.add(`mode:${factor.mode}`);
    });
  });

export type EmissionFactor = z.infer<typeof emissionFactorSchema>;
export type EmissionRegister = z.infer<typeof emissionRegisterSchema>;
