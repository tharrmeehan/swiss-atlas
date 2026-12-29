/** A tiny commune with three lines and a handful of fictional residents, in the published layout. */
import { WALK_STATUSES, type WalkManifest } from "../../src/domain/contracts";
import { encode } from "../mobility/feed";
import {
  BUILD,
  encodeSample,
  ERRAND,
  HOME,
  WORK,
  type SampleHousehold,
} from "../population/sample";
import { parseRecords } from "../../src/features/population/data/records";

const [ZURICH, WINTERTHUR] = [0, 1];
export const COMMUNE = 230;

/**
 * Residents of Winterthur, in order of their numbers after the one of Zürich:
 * 1 walks to work and back, 2 has a local trip without a route and then a walk, 3 works elsewhere,
 * 4 stays at home, 5 starts a walk at the minute 1 arrives.
 */
export const households: SampleHousehold[] = [
  {
    zone: ZURICH,
    weight: 40_000,
    people: [
      {
        trips: [
          [470, 20, ZURICH, WORK, WORK],
          [900, 20, ZURICH, HOME, WORK],
        ],
      },
    ],
  },
  {
    zone: WINTERTHUR,
    weight: 50_000,
    people: [
      {
        trips: [
          [480, 10, WINTERTHUR, WORK, WORK],
          [1000, 10, WINTERTHUR, HOME, WORK],
        ],
      },
      {
        trips: [
          [600, 10, WINTERTHUR, ERRAND, ERRAND],
          [700, 10, WINTERTHUR, HOME, ERRAND],
        ],
      },
      {
        trips: [
          [480, 30, ZURICH, WORK, WORK],
          [1000, 30, WINTERTHUR, HOME, WORK],
        ],
      },
      {},
      {
        trips: [
          [490, 10, WINTERTHUR, ERRAND, ERRAND],
          [520, 10, WINTERTHUR, HOME, ERRAND],
        ],
      },
    ],
  },
];

export const populationFile = (build = BUILD) => encodeSample(households, build);
export const records = parseRecords(populationFile());

/**
 * Lines, in millionths of a degree: A runs 1,000 east, B from its end 1,000 north, C is A and B in
 * one. Way 0 is A then B, way 1 is B alone.
 */
export function regionFile(change: { build?: string; rows?: number[]; status?: number[] } = {}) {
  const rows = change.rows ?? [2, 3, 4, 5, 8, 9];
  const status = change.status ?? [0, 0, 1, 0, 0, 2];
  return encode(
    {
      schemaVersion: "1.0",
      populationBuildId: change.build ?? BUILD,
      networkVersion: "2026-02",
      commune: COMMUNE,
    },
    [
      ["tripRow", "uint32", rows],
      ["tripStatus", "uint8", status],
      // Way 0 forwards and back, way 1 against its direction, way 1 along it.
      ["walkWay", "uint32", [0, 1, 3, 2]],
      ["wayLines", "uint16", [2, 1]],
      ["wayDecimetres", "uint32", [8000, 4000]],
      ["wayLine", "uint32", [0, 3, 3]],
      ["lineKind", "uint8", [1, 0]],
      ["lineId", "uint8", Array.from({ length: 32 }, (_, index) => index)],
      ["lineLon", "int32", [8_700_000, 8_710_000]],
      ["lineLat", "int32", [47_500_000, 47_510_000]],
      ["lineSteps", "uint16", [2, 1]],
      // The second line is stored from north to south and always used from south to north.
      ["stepLon", "int16", [5000, 5000, 0]],
      ["stepLat", "int16", [0, 0, -10_000]],
    ],
  );
}

export const walkManifest: WalkManifest = {
  schemaVersion: "1.0",
  populationBuildId: BUILD,
  networkDatasetId: "swisstopo.swisstlm3d",
  networkVersion: "2026-02",
  profileVersion: "1",
  seed: "7",
  classification: "synthetic",
  statuses: [...WALK_STATUSES] as unknown as WalkManifest["statuses"],
  kinds: ["path", "street"],
  datasetIds: ["swisstopo.swisstlm3d"],
  assumptions: [{ id: "speed", value: "1.6", note: "Nobody walks faster." }],
  rules: ["Each place is drawn once."],
  regions: [
    {
      number: COMMUNE,
      path: "walks-230.bin",
      bbox: [8.65, 47.44, 8.81, 47.55],
      center: [8.71, 47.505],
      residentRecords: 5,
      walkingRecords: 3,
      localTrips: 6,
      byStatus: [4, 1, 1, 0],
      weightedWalks: 200,
      ways: 2,
      linesUsed: 2,
      distanceM: [400, 800, 800],
      junctionsUsable: 3,
      network: {
        lines: 2,
        nodes: 3,
        lengthKm: 1.2,
        parts: 1,
        connectedShare: 1,
        connectedShareSettled: 1,
        excluded: [],
      },
      checkpoints: [],
    },
  ],
};
