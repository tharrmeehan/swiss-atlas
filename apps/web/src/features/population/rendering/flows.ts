/**
 * Trips between communes as map data.
 *
 * The arcs join the centres of two built-up areas. They are symbols for a relation, not ways: they
 * bend by a fixed amount, always to the right of the direction of travel, so that both directions of
 * a pair stay apart and no arc can be mistaken for a road or a railway.
 */
import type { FeatureCollection, Position } from "geojson";
import type { PopulationRecords } from "../data/records";
import { WEIGHT_UNIT } from "../data/records";
import type { Flow } from "../engine/flows";

const DEGREE = 100_000;
const BEND = 0.18;
const POINTS = 20;

/** Line width and ring radius in pixels. Both grow with the square root of the number of trips. */
const lineWidth = (trips: number) => Math.min(12, Math.max(1, Math.sqrt(trips) / 7));
const ringRadius = (trips: number) => Math.min(30, 4 + Math.sqrt(trips) / 14);

/** Flows between two communes as arcs, flows within one as rings. Others have no place. */
export function flowFeatures(
  records: PopulationRecords,
  flows: readonly Flow[],
): FeatureCollection {
  const { communes, zone } = records;
  const place = (index: number): [number, number] => [
    zone.lon[index]! / DEGREE,
    zone.lat[index]! / DEGREE,
  ];
  const features: FeatureCollection["features"] = [];
  // Small ones first: the largest end up on top.
  for (const { from, to, weight } of [...flows].reverse()) {
    if (from >= communes || to >= communes) continue;
    const trips = Math.round(weight / WEIGHT_UNIT);
    features.push(
      from === to
        ? {
            type: "Feature",
            properties: { trips, width: ringRadius(trips), kind: "within" },
            geometry: { type: "Point", coordinates: place(from) },
          }
        : {
            type: "Feature",
            properties: { trips, width: lineWidth(trips), kind: "between" },
            geometry: { type: "LineString", coordinates: arc(place(from), place(to)) },
          },
    );
  }
  return { type: "FeatureCollection", features };
}

/** Everything the map can place, largest first, up to a limit for pairs and one for communes. */
export function largestFlows(
  records: PopulationRecords,
  flows: readonly Flow[],
  pairs: number,
  within: number,
): Flow[] {
  const located = flows.filter(({ from, to }) => from < records.communes && to < records.communes);
  return [
    ...located.filter(({ from, to }) => from !== to).slice(0, pairs),
    ...located.filter(({ from, to }) => from === to).slice(0, within),
  ].sort((a, b) => b.weight - a.weight);
}

function arc(from: [number, number], to: [number, number]): Position[] {
  // A degree of longitude is shorter than one of latitude. Without this, arcs would lean.
  const squeeze = Math.cos((((from[1] + to[1]) / 2) * Math.PI) / 180);
  const [dx, dy] = [(to[0] - from[0]) * squeeze, to[1] - from[1]];
  const control = [
    (from[0] + to[0]) / 2 + (dy * BEND) / squeeze,
    (from[1] + to[1]) / 2 - dx * BEND,
  ] as const;
  return Array.from({ length: POINTS + 1 }, (_, step) => {
    const t = step / POINTS;
    const mix = (a: number, b: number, c: number) =>
      (1 - t) ** 2 * a + 2 * (1 - t) * t * b + t ** 2 * c;
    return [mix(from[0], control[0], to[0]), mix(from[1], control[1], to[1])];
  });
}
