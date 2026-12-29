/**
 * A crossroads in Winterthur with a few drives, in the published layout, and a slow reference that
 * shares no code with the evaluator.
 */
import { ROAD_KINDS, ROAD_STATUSES, type RoadManifest } from "../../src/domain/contracts";
import { parseRecords } from "../../src/features/population/data/records";
import { MINUTE_MS, parseRoads, SHARE } from "../../src/features/roads/data/roads";
import { parseShard, type RouteShard } from "../../src/features/roads/data/shard";
import type { RunName } from "../../src/features/roads/engine/drives";
import { encode } from "../mobility/feed";
import {
  BUILD,
  encodeSample,
  ERRAND,
  HOME,
  WORK,
  type SampleHousehold,
} from "../population/sample";

const [ZURICH, WINTERTHUR] = [0, 1];
export const DRIVES = "drivebuild";
const status = (name: (typeof ROAD_STATUSES)[number]) => ROAD_STATUSES.indexOf(name);

/**
 * Residents by number:
 * 0 (Zürich) is not in the region. 1 drives to work at 07:59, across the edge of two files at 08:00, and back.
 * 2 shares the household of 1 and takes the same car in the evening. 3 drives behind 1 and has to
 * wait in the second run. 4 is on foot.
 */
export const households: SampleHousehold[] = [
  { zone: ZURICH, weight: 40_000, people: [{ trips: [[470, 20, ZURICH, WORK, WORK], [900, 20, ZURICH, HOME, WORK]] }] },
  {
    zone: WINTERTHUR,
    weight: 50_000,
    people: [
      { trips: [[479, 10, WINTERTHUR, WORK, WORK], [1000, 10, WINTERTHUR, HOME, WORK]] },
      { trips: [[1020, 10, WINTERTHUR, ERRAND, ERRAND], [1100, 10, WINTERTHUR, HOME, ERRAND]] },
    ],
  },
  { zone: WINTERTHUR, weight: 50_000, people: [{ trips: [[479, 12, WINTERTHUR, WORK, WORK], [1000, 12, WINTERTHUR, HOME, WORK]] }] },
  { zone: WINTERTHUR, weight: 50_000, people: [{ trips: [[600, 10, WINTERTHUR, ERRAND, ERRAND], [700, 10, WINTERTHUR, HOME, ERRAND]] }] },
]; // prettier-ignore

export const populationFile = (build = BUILD) => encodeSample(households, build);
export const records = parseRecords(populationFile());

/**
 * Segments: 0 runs 1,000 units east, 1 goes on east, 2 goes north from their meeting point, 3 goes
 * east from the end of 1 but is one way against its drawing, 4 has no traffic and no shape.
 */
const TIMES = {
  forward: [60_000, 90_000, 60_000, 0, 30_000],
  backward: [60_000, 90_000, 0, 45_000, 30_000],
};
const METRES = [800, 1200, 700, 600, 250];

type Route = { journey: number; edges: number[]; lost: number[]; begin: number; end: number };
/** Edges are twice the segment, plus 1 against its drawing. */
export const ROUTES: Route[] = [
  // 1 to work: half of 0, all of 1 with a signal at its end, a quarter of 1 back … and back home.
  { journey: 0, edges: [0, 2], lost: [4000, 0], begin: 500, end: 500 },
  { journey: 1, edges: [3, 1], lost: [2000, 0], begin: 500, end: 500 },
  // 2 goes round the corner and comes back over the same street twice.
  { journey: 2, edges: [0, 4], lost: [0, 0], begin: 500, end: 1000 },
  { journey: 3, edges: [7, 3, 1], lost: [0, 0, 0], begin: 0, end: 500 },
  // 3 follows 1 over the limited edge 0.
  { journey: 4, edges: [0, 2], lost: [4000, 0], begin: 500, end: 900 },
  { journey: 5, edges: [3, 1], lost: [2000, 0], begin: 100, end: 500 },
];
/** In the second run, journey 4 waits 20 s at the end of its first edge. */
export const WAITS = [{ journey: 4, ordinal: 0, wait: 20_000 }];

const timeOf = (edge: number) => (edge & 1 ? TIMES.backward : TIMES.forward)[edge >> 1]!;
const partOf = (route: Route, row: number): [number, number] => [
  row === 0 ? route.begin : 0,
  row === route.edges.length - 1 ? route.end : SHARE,
];
const moving = (route: Route, row: number) => {
  const [a, b] = partOf(route, row);
  const whole = timeOf(route.edges[row]!);
  return Math.floor((whole * b) / SHARE) - Math.floor((whole * a) / SHARE);
};
const spent = (route: Route) =>
  route.edges.reduce((sum, _, row) => sum + moving(route, row) + route.lost[row]!, 0);

export function roadsFile(change: { build?: string; population?: string; spent?: number } = {}) {
  const D = status("driving");
  const F = status("on_foot");
  return encode(
    {
      schemaVersion: "1.0",
      buildId: change.build ?? DRIVES,
      populationBuildId: change.population ?? BUILD,
      texts: ["1", "Hauptstrasse"],
    },
    [
      ["segmentWay", "uint32", [11, 12, 13, 14, 15]],
      ["segmentFirst", "uint16", [0, 0, 0, 2, 0]],
      ["segmentLast", "uint16", [3, 1, 2, 5, 1]],
      ["segmentKind", "uint8", [3, 4, 7, 7, 6]],
      ["segmentName", "uint16", [2, 2, 0, 0, 0]],
      ["segmentRef", "uint16", [1, 0, 0, 0, 0]],
      ["segmentFlags", "uint8", [1, 0, 2, 0, 0]],
      ["segmentDecimetres", "uint32", METRES.map((metres) => metres * 10)],
      ["limitForward", "uint8", [50, 80, 0, 0, 30]],
      ["limitBackward", "uint8", [50, 80, 0, 30, 0]],
      ["timeForward", "uint32", TIMES.forward],
      ["timeBackward", "uint32", TIMES.backward],
      ["lineLon", "int32", [8_700_000, 8_710_000, 8_710_000, 8_725_000]],
      ["lineLat", "int32", [47_500_000, 47_500_000, 47_500_000, 47_500_000]],
      ["lineSteps", "uint16", [2, 1, 1, 1]],
      ["stepLon", "int16", [5000, 5000, 15_000, 0, 8000]],
      ["stepLat", "int16", [0, 0, 0, 6000, 0]],
      ["tripRow", "uint32", [2, 3, 4, 5, 6, 7, 8, 9]],
      ["tripStatus", "uint8", [D, D, D, D, D, D, F, F]],
      ["journeyCar", "uint32", [0, 0, 0, 0, 1, 1]],
      ["journeyTime", "uint32", ROUTES.map((route, row) => (row === 0 ? change.spent : undefined) ?? spent(route))],
      ["journeyDecimetres", "uint32", ROUTES.map((route) => metresOf(route) * 10)],
      ["carHousehold", "uint32", [1, 2]],
      ["waitJourney", "uint32", WAITS.map(({ journey }) => journey)],
      ["waitOrdinal", "uint16", WAITS.map(({ ordinal }) => ordinal)],
      ["waitTime", "uint32", WAITS.map(({ wait }) => wait)],
    ],
  ); // prettier-ignore
}

export function shardFile(
  start: number,
  journeys: number[],
  change: { build?: string; lost?: number } = {},
) {
  const routes = journeys.map((journey) => ROUTES[journey]!);
  return encode(
    {
      schemaVersion: "1.0",
      buildId: change.build ?? DRIVES,
      populationBuildId: BUILD,
      startMinute: start,
      endMinute: start + 480,
    },
    [
      ["journey", "uint32", journeys],
      ["routeEdges", "uint16", routes.map(({ edges }) => edges.length)],
      ["routeBegin", "uint16", routes.map(({ begin }) => begin)],
      ["routeEnd", "uint16", routes.map(({ end }) => end)],
      ["edge", "int32", routes.flatMap(({ edges }) => edges)],
      ["edgeLost", "uint16", routes.flatMap(({ lost }) => lost.map((value) => value + (change.lost ?? 0)))],
    ],
  ); // prettier-ignore
}

/** Eight hours each. Journeys 0 and 4 leave at 07:59 and arrive after 08:00, so they are in two. */
export const SHARDS = [
  { path: "roads-00.bin", startMinute: 0, endMinute: 480, journeys: 2 },
  { path: "roads-08.bin", startMinute: 480, endMinute: 960, journeys: 2 },
  { path: "roads-16.bin", startMinute: 960, endMinute: 1440, journeys: 4 },
];
export const IN_SHARD = [[0, 4], [0, 4], [1, 2, 3, 5]]; // prettier-ignore

export const roads = parseRoads(roadsFile(), records);
export const shards: RouteShard[] = SHARDS.map((info, index) =>
  parseShard(shardFile(info.startMinute, IN_SHARD[index]!), roads, info),
);

function metresOf(route: Route): number {
  return route.edges.reduce((sum, edge, row) => {
    const [a, b] = partOf(route, row);
    return sum + (METRES[edge >> 1]! * (b - a)) / SHARE;
  }, 0);
}

/** Every use of every edge, one after the other: when it begins, when the car stops, and leaves. */
export function traversals(run: RunName) {
  return ROUTES.flatMap((route) => {
    const trip = roads.journeys.trip[route.journey]!;
    let clock = records.trip.departure[trip]! * MINUTE_MS;
    return route.edges.map((edge, ordinal) => {
      const [a, b] = partOf(route, ordinal);
      const enter = clock;
      const reach = enter + moving(route, ordinal);
      const ready = reach + route.lost[ordinal]!;
      const wait = WAITS.find(
        (entry) => entry.journey === route.journey && entry.ordinal === ordinal,
      );
      const exit = ready + (run === "limited" ? (wait?.wait ?? 0) : 0);
      clock = exit;
      const metres = (METRES[edge >> 1]! * (b - a)) / SHARE;
      return { journey: route.journey, ordinal, edge, enter, reach, ready, exit, metres };
    });
  });
}

export const roadManifest: RoadManifest = {
  schemaVersion: "1.0",
  path: "roads.bin",
  buildId: DRIVES,
  populationBuildId: BUILD,
  networkDatasetId: "osm.switzerland",
  networkVersion: "2026-01-01",
  networkDigest: "abc",
  profileVersion: "1",
  scenarioVersion: "1",
  costPolicy: "quickest",
  seed: "7",
  classification: "synthetic",
  region: "winterthur",
  area: ["municipality:230"],
  communes: 1,
  bufferM: 1000,
  bbox: [8.65, 47.44, 8.81, 47.55],
  center: [8.71, 47.5],
  statuses: [...ROAD_STATUSES] as unknown as RoadManifest["statuses"],
  unresolved: ["no_anchor", "unreachable", "edge_of_extract", "too_late"],
  kinds: [...ROAD_KINDS] as unknown as RoadManifest["kinds"],
  datasetIds: ["osm.switzerland"],
  assumptions: [{ id: "speed", value: "0.8", note: "Slower than the limit." }],
  rules: ["Nobody is added."],
  residentRecords: 4,
  trips: 8,
  byStatus: ROAD_STATUSES.map((name) => (name === "driving" ? 6 : name === "on_foot" ? 2 : 0)),
  cars: 2,
  drivers: 3,
  journeys: 6,
  traversals: 13,
  segments: 5,
  segmentsUsed: 4,
  vehicleKm: 8,
  distanceM: [1000, 1000, 1600],
  driveS: [60, 80, 120],
  waitS: [300, 500, 600],
  network: {
    segments: 5,
    nodes: 6,
    lengthKm: 3.6,
    connectedShare: 1,
    connectedShareBuiltUp: 0.98,
    limitShare: 0.5,
    blockingPoints: 1,
    turnRules: { applied: 3 },
    excluded: [{ reason: "service road", lengthKm: 2 }],
  },
  windowMinutes: 15,
  shards: SHARDS,
  comparison: {
    name: "the test tunnel",
    vehiclesPerHour: 60,
    headwayS: 60,
    outlets: [0],
    journeys: 6,
    journeysThrough: 3,
    journeysWaiting: 1,
    completedFree: 6,
    completedLimited: 6,
    late: 0,
    movedDepartures: 0,
    medianExtraS: 0,
    p95ExtraS: 15,
    medianExtraThroughS: 0,
    p95ExtraThroughS: 18,
    longestWaitS: 20,
    totalWaitS: 20,
    mostWaiting: 1,
  },
  checkpoints: [],
};
