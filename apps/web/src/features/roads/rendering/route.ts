/** The route of one drive as map data: what is behind the car, and what lies ahead. */
import type { FeatureCollection, Position } from "geojson";
import type { BBox } from "../../../domain/contracts";
import { degrees } from "../../mobility/rendering/route";
import { SHARE } from "../data/roads";
import type { DriveEvaluator } from "../engine/drives";

/** Points of a route from its start to its end, cut at the ends, without repeating any. */
export function drivePoints(evaluator: DriveEvaluator, journey: number): Position[] {
  const route = evaluator.routeOf(journey, "free");
  if (!route) return [];
  const { shapes } = evaluator.roads.segments;
  const { shard, low, high } = route;
  const points: Position[] = [];
  const add = (x: number, y: number) => {
    const point = degrees(x, y);
    const last = points.at(-1);
    if (!last || last[0] !== point[0] || last[1] !== point[1]) points.push(point);
  };
  for (let row = low; row < high; row++) {
    const edge = shard.edge[row]!;
    const start = shapes.first[edge >> 1]!;
    const end = shapes.first[(edge >> 1) + 1]! - 1;
    const total = shapes.along[end]!;
    const from = (total * shard.begin[row]!) / SHARE;
    const to = (total * shard.end[row]!) / SHARE;
    // Distance in the direction of travel, whichever way the line is drawn.
    const against = (edge & 1) === 1;
    const at = (index: number) =>
      against ? total - shapes.along[end - index]! : shapes.along[start + index]!;
    const x = (index: number) => shapes.x[against ? end - index : start + index]!;
    const y = (index: number) => shapes.y[against ? end - index : start + index]!;
    for (let index = 0; index < end - start; index++) {
      const length = at(index + 1) - at(index);
      if (at(index + 1) < from || at(index) > to) continue;
      for (const distance of [Math.max(from, at(index)), Math.min(to, at(index + 1))]) {
        const part = length > 0 ? (distance - at(index)) / length : 0;
        add(
          x(index) + (x(index + 1) - x(index)) * part,
          y(index) + (y(index + 1) - y(index)) * part,
        );
      }
    }
  }
  return points;
}

/** `done` is the share of the distance behind the car. Same layers as for other journeys. */
export function driveFeatures(points: readonly Position[], done: number): FeatureCollection {
  const [behind, ahead] = split(points, done);
  const line = (part: "done" | "ahead", coordinates: Position[]): FeatureCollection["features"] =>
    coordinates.length < 2
      ? []
      : [
          {
            type: "Feature",
            properties: { part },
            geometry: { type: "LineString", coordinates },
          },
        ];
  const end = (name: string, at: Position | undefined): FeatureCollection["features"] =>
    at
      ? [
          {
            type: "Feature",
            properties: { end: name },
            geometry: { type: "Point", coordinates: at },
          },
        ]
      : [];
  return {
    type: "FeatureCollection",
    features: [
      ...end("start", points[0]),
      ...end("destination", points.at(-1)),
      ...line("ahead", ahead),
      ...line("done", behind),
    ],
  };
}

function split(points: readonly Position[], done: number): [Position[], Position[]] {
  // Within one drive the scale of the map hardly changes, so plain degrees do for a share.
  const narrow = Math.cos(((points[0]?.[1] ?? 47) * Math.PI) / 180);
  const along = [0];
  for (let index = 1; index < points.length; index++) {
    const [lon = 0, lat = 0] = points[index]!;
    const [before = 0, below = 0] = points[index - 1]!;
    along.push(along[index - 1]! + Math.hypot((lon - before) * narrow, lat - below));
  }
  const target = (along.at(-1) ?? 0) * Math.min(1, Math.max(0, done));
  const index = along.findIndex((distance) => distance >= target);
  if (index <= 0) return done >= 1 ? [[...points], []] : [[], [...points]];
  const [from, to] = [points[index - 1]!, points[index]!];
  const part = (target - along[index - 1]!) / (along[index]! - along[index - 1]!);
  const cut = [from[0]! + (to[0]! - from[0]!) * part, from[1]! + (to[1]! - from[1]!) * part];
  if (index === points.length - 1 && part >= 1) return [[...points], []];
  return [
    [...points.slice(0, index), cut],
    [cut, ...points.slice(index)],
  ];
}

export function boundsOf(points: readonly Position[]): BBox {
  const box: BBox = [180, 90, -180, -90];
  for (const [lon = 0, lat = 0] of points) {
    box[0] = Math.min(box[0], lon);
    box[1] = Math.min(box[1], lat);
    box[2] = Math.max(box[2], lon);
    box[3] = Math.max(box[3], lat);
  }
  return box;
}
