/**
 * A crossroads in Winterthur with a few drives, in the published layout, and a slow reference that
 * shares no code with the engine.
 */
import { gzipSync } from "node:zlib";
import { ROAD_KINDS, type RoadManifest } from "../../src/domain/contracts";
import { parseCars, type CarHour } from "../../src/features/roads/data/cars";
import { parseDelays, parseNetwork } from "../../src/features/roads/data/network";
import type { RunName } from "../../src/features/roads/engine/fleet";
import { encode } from "../mobility/feed";
import {
  BUILD,
  encodeSample,
  ERRAND,
  HOME,
  WORK,
  type SampleHousehold,
  type SamplePerson,
} from "../population/sample";

export const CARS = "carbuild";
const [ZURICH, WINTERTHUR] = [0, 1];
const zurich: SamplePerson[] = [
  { trips: [[470, 20, ZURICH, WORK, WORK], [900, 20, ZURICH, HOME, WORK]] },
]; // prettier-ignore
/** Drives at 07:59 across the edge of two hours, and back. The other one takes the same car later. */
const couple: SamplePerson[] = [
  { trips: [[479, 10, WINTERTHUR, WORK, WORK], [1000, 10, WINTERTHUR, HOME, WORK]] },
  { trips: [[1020, 10, WINTERTHUR, ERRAND, ERRAND], [1100, 10, WINTERTHUR, HOME, ERRAND]] },
]; // prettier-ignore
/** Drives as well, but the map does not know this household. */
const unsampled: SamplePerson[] = [
  { trips: [[479, 2, WINTERTHUR, WORK, WORK], [1000, 12, WINTERTHUR, HOME, WORK]] },
]; // prettier-ignore

/** Numbers in the whole population: 0 in Zürich, 1 to 3 in Winterthur. */
export const DRIVER = 1;
export const PARTNER = 2;
export const OUTSIDER = 3;
export const households: SampleHousehold[] = [
  { zone: ZURICH, weight: 40_000, people: zurich, number: 0 },
  { zone: WINTERTHUR, weight: 50_000, people: couple, number: 1 },
];
export const populationFile = (build = BUILD) => encodeSample(households, build);

function commune(zone: number, homes: SamplePerson[][], driven: (person: number) => boolean) {
  const people = homes.flat();
  const trips = people.flatMap(({ trips = [] }) => trips);
  return encode({ schemaVersion: "2.0", buildId: BUILD, zone }, [
    ["householdSize", "uint8", homes.map((home) => home.length)],
    ["personAge", "uint8", people.map(() => 3)],
    ["personRole", "uint8", people.map(() => 4)],
    ["personWork", "int16", people.map(() => zone)],
    ["personEducation", "int16", people.map(() => -1)],
    ["personTrips", "uint8", people.map(({ trips = [] }) => trips.length)],
    ["tripDeparture", "uint16", trips.map((trip) => trip[0])],
    ["tripMinutes", "uint16", trips.map((trip) => trip[1])],
    ["tripZone", "uint16", trips.map((trip) => trip[2])],
    ["tripActivity", "uint8", trips.map((trip) => trip[3])],
    ["tripPurpose", "uint8", trips.map((trip) => trip[4])],
    [
      "tripDriven",
      "uint8",
      people.flatMap(({ trips = [] }, person) => trips.map(() => (driven(person) ? 1 : 0))),
    ],
  ]);
}
const members = [
  commune(ZURICH, [zurich], () => false),
  commune(WINTERTHUR, [couple, unsampled], () => true),
].map((buffer) => gzipSync(new Uint8Array(buffer)));
export const peopleFile = Buffer.concat(members);

/**
 * Segments: 0 runs east, 1 goes on east, 2 goes north from their meeting point, 3 is drawn towards the
 * end of 1 and one way against its drawing, 4 carries no cars and has no shape.
 */
const FORWARD = [60_000, 90_000, 60_000, 0, 30_000];
const BACKWARD = [60_000, 90_000, 60_000, 45_000, 30_000];
const METRES = [800, 1200, 700, 600, 250];
/** [edge, what follows, milliseconds lost], the most usual one first. */
const TURNS: [number, [number, number][]][] = [
  [0, [[2, 0], [4, 2000]]],
  [1, []],
  [2, [[7, 12_000]]],
  [3, [[1, 0]]],
  [4, []],
  [5, [[1, 3000]]],
  [6, []],
  [7, []],
]; // prettier-ignore
const flat = TURNS.flatMap(([edge, others]) =>
  others.map(([other, lost]) => [other - edge, lost] as const),
);

export const networkFile = (build = CARS) =>
  encode(
    {
      schemaVersion: "2.0",
      buildId: build,
      populationBuildId: BUILD,
      texts: ["Dorfstrasse", "A1;A4"],
    },
    [
      ["segmentWay", "uint32", [100, 100, 200, 300, 400]],
      ["segmentFirst", "uint16", [0, 4, 0, 0, 0]],
      ["segmentLast", "uint16", [4, 9, 3, 2, 1]],
      ["segmentKind", "uint8", [3, 3, 7, 0, 7]],
      ["segmentName", "uint32", [1, 1, 0, 0, 0]],
      ["segmentRef", "uint32", [0, 0, 0, 2, 0]],
      ["segmentFlags", "uint8", [0, 0, 0, 1, 0]],
      ["segmentDecimetres", "uint32", METRES.map((metres) => metres * 10)],
      ["limitForward", "uint8", [50, 50, 0, 0, 30]],
      ["limitBackward", "uint8", [50, 50, 0, 100, 30]],
      ["timeForward", "uint32", FORWARD],
      ["timeBackward", "uint32", BACKWARD],
      ["capacityForward", "uint16", [1000, 500, 600, 0, 600]],
      ["capacityBackward", "uint16", [1000, 500, 600, 4000, 600]],
      ["lineLon", "int32", [8_700_000, 8_710_000, 8_710_000, 8_730_000]],
      ["lineLat", "int32", [47_500_000, 47_500_000, 47_500_000, 47_500_000]],
      ["lineSteps", "uint16", [1, 2, 1, 1]],
      ["stepLon", "int16", [10_000, 4000, 6000, 0, -10_000]],
      ["stepLat", "int16", [0, 0, 0, 7000, 0]],
      ["turnCount", "uint8", TURNS.map(([, others]) => others.length)],
      ["turnStep", "int32", flat.map(([step]) => step)],
      ["turnLost", "uint16", flat.map(([, lost]) => lost)],
    ],
  );

/** Cars wait at the end of edge 2: 30 s around 08:02, a minute around 08:07, in units of 100 ms. */
const waits = Array.from({ length: 288 }, (_, bin) => (bin === 96 ? 300 : bin === 97 ? 600 : 0));
export const delaysFile = (build = CARS) =>
  encode(
    { schemaVersion: "2.0", buildId: build, populationBuildId: BUILD, binMs: 300_000, bins: 288, unitMs: 100 },
    [
      ["edge", "uint32", [2]],
      ["wait", "uint16", waits],
    ],
  ); // prettier-ignore

type Route = {
  person: number;
  trip: number;
  /** Minute and second. */
  start: [number, number];
  edges: number[];
  begin: number;
  end: number;
  turns: number[];
};
export const ROUTES: Route[] = [
  { person: DRIVER, trip: 0, start: [479, 30], edges: [0, 2, 7], begin: 500, end: 250, turns: [2, 255] },
  { person: DRIVER, trip: 1, start: [1000, 5], edges: [3, 1], begin: 400, end: 500, turns: [1, 255] },
  { person: PARTNER, trip: 0, start: [1020, 0], edges: [0, 4], begin: 500, end: 900, turns: [0, 1, 0, 255] },
  { person: PARTNER, trip: 1, start: [1100, 59], edges: [5, 1], begin: 100, end: 500, turns: [1, 255] },
  { person: OUTSIDER, trip: 0, start: [479, 45], edges: [0, 2, 7], begin: 100, end: 800, turns: [2, 255] },
  { person: OUTSIDER, trip: 1, start: [1000, 0], edges: [2], begin: 200, end: 700, turns: [0, 255] },
]; // prettier-ignore

/** Hours with cars, and which drives touch them. */
export const HOURS: Record<number, number[]> = {
  7: [0, 4],
  8: [0, 4],
  16: [1, 5],
  17: [2],
  18: [3],
};

export const carsFile = (hour: number, build = CARS) => {
  const routes = (HOURS[hour] ?? []).map((index) => ROUTES[index]!);
  return encode({ schemaVersion: "2.0", buildId: build, populationBuildId: BUILD, hour }, [
    ["person", "uint32", routes.map(({ person }) => person)],
    ["trip", "uint8", routes.map(({ trip }) => trip)],
    ["startMinute", "uint16", routes.map(({ start }) => start[0])],
    ["startSecond", "uint8", routes.map(({ start }) => start[1])],
    ["firstEdge", "int32", routes.map(({ edges }) => edges[0]!)],
    ["begin", "uint16", routes.map(({ begin }) => begin)],
    ["end", "uint16", routes.map(({ end }) => end)],
    ["turns", "uint8", routes.flatMap(({ turns }) => turns)],
  ]);
};
export const useFile = (hour: number, build = CARS) =>
  encode({ schemaVersion: "2.0", buildId: build, populationBuildId: BUILD, hour }, [
    ["edge", "uint32", [0, 2]],
    ["cars", "uint16", [120, 2]],
  ]);

export const network = parseNetwork(networkFile());
export const delays = parseDelays(delaysFile(), network);
export const cars = (hour: number): CarHour => parseCars(carsFile(hour), network, hour);

// --- the slow way ---------------------------------------------------------------------------------

export type Stretch = {
  edge: number;
  state: "moving" | "queue" | "junction";
  from: number;
  to: number;
  /** Share of the edge at both moments. */
  share: [number, number];
};

function waitAt(edge: number, time: number): number {
  if (edge !== 2) return 0;
  const place = (time - 150_000) / 300_000;
  const bin = Math.floor(place);
  const [low, high] = [waits[bin] ?? 0, waits[bin + 1] ?? 0].map((value) => value * 100);
  // The small addition undoes the rounding of the fraction.
  return Math.floor(low! + (high! - low!) * (place - bin) + 1e-6);
}

/** Everything a car does, one after the other. */
export function stretches(route: Route, run: RunName): Stretch[] {
  const result: Stretch[] = [];
  let clock = (route.start[0] * 60 + route.start[1]) * 1000;
  route.edges.forEach((edge, index) => {
    const last = index === route.edges.length - 1;
    const [low, high] = [index === 0 ? route.begin : 0, last ? route.end : 1000];
    const whole = ((edge & 1) === 1 ? BACKWARD : FORWARD)[edge >> 1]!;
    const moving = Math.floor((whole * high) / 1000) - Math.floor((whole * low) / 1000);
    const add = (state: Stretch["state"], length: number, share: [number, number]) => {
      if (length > 0) result.push({ edge, state, from: clock, to: clock + length, share });
      clock += length;
    };
    add("moving", moving, [low / 1000, high / 1000]);
    if (last) return;
    if (run === "jams") add("queue", waitAt(edge, clock), [1, 1]);
    const next = TURNS[edge]![1].find(([other]) => other === route.edges[index + 1])!;
    add("junction", next[1], [1, 1]);
  });
  return result;
}

export function reference(now: number, run: RunName) {
  return ROUTES.flatMap((route) => {
    const at = stretches(route, run).find(({ from, to }) => from <= now && now < to);
    if (!at) return [];
    const done = at.state === "moving" ? (now - at.from) / (at.to - at.from) : 1;
    const share = at.share[0] + (at.share[1] - at.share[0]) * done;
    return [{ person: route.person, trip: route.trip, state: at.state, edge: at.edge, share }];
  });
}

const course = Array.from({ length: 1440 }, (_, minute) => (minute === 1000 ? 2 : 0));

export const roadManifest: RoadManifest = {
  schemaVersion: "2.0",
  buildId: CARS,
  populationBuildId: BUILD,
  networkDatasetId: "osm.switzerland",
  networkVersion: "2026-01-01",
  networkDigest: "abc",
  profileVersion: "2",
  scenarioVersion: "2",
  seed: "7",
  classification: "synthetic",
  region: "winterthur",
  area: ["municipality:230"],
  communes: 1,
  bbox: [8.65, 47.45, 8.8, 47.55],
  center: [8.72, 47.5],
  kinds: ROAD_KINDS as unknown as RoadManifest["kinds"],
  datasetIds: ["osm.switzerland"],
  assumptions: [{ id: "rounds", value: "6", note: "How often the day is repeated." }],
  rules: ["One car stands for one car."],
  residents: 4,
  trips: 8,
  drives: 6,
  drivers: 3,
  cars: 2,
  carsDriven: 2,
  householdsWithACar: 0.75,
  householdsWithTwoCars: 0.25,
  traversals: 13,
  segments: 5,
  segmentsUsed: 4,
  vehicleKm: 7.4,
  distanceM: [600, 1750, 2520],
  driveS: [45, 120, 200],
  network: {
    segments: 5,
    nodes: 6,
    lengthKm: 3.6,
    connectedShare: 1,
    connectedShareBuiltUp: 1,
    limitShare: 0.8,
    blockingPoints: 0,
    turnRules: { applied: 1 },
    excluded: [{ reason: "track", lengthKm: 2 }],
  },
  fit: [
    { group: "purpose", label: "work", model: 4, reference: 4 },
    { group: "age", label: "3", model: 6, reference: 6 },
  ],
  comparison: {
    stations: 1,
    published: 2,
    totalRatio: 0.72,
    medianRatio: 0.72,
    ratio25: 0.72,
    ratio75: 0.72,
    correlation: 1,
    morningRatio: 0.8,
    eveningRatio: 0.7,
  },
  stations: [
    {
      number: 7,
      name: "WINTERTHUR",
      road: "A 1",
      edges: [7],
      counted: 50_000,
      modelled: 36_000,
      countedEvening: 4000,
      modelledEvening: 2800,
    },
  ],
  jams: {
    rounds: 7,
    roads: 1,
    drivingH: 0.3,
    waitingH: 0.02,
    drivesWaiting: 0.33,
    medianS: 0,
    p95S: 60,
    lateFree: 0,
    late: 0.17,
    byRound: [0.1, 0.02],
  },
  course,
  courseFree: course,
  networkPath: "network.bin",
  delaysPath: "delays.bin",
  hours: Object.entries(HOURS).map(([hour, drives]) => ({
    hour: Number(hour),
    drives: drives.length,
    cars: `cars-${hour}.bin`,
    use: `use-${hour}.bin`,
  })),
  people: {
    path: "people.bin",
    offsets: [0, members[0]!.length, peopleFile.length, peopleFile.length],
    firstPerson: [0, 1, 4, 4],
  },
  checkpoints: [],
  artifacts: [],
};
