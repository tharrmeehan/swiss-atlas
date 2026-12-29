/** The way of one walk as map data, in the direction it is walked. */
import type { FeatureCollection, Position } from "geojson";
import type { BBox } from "../../../domain/contracts";
import { degrees } from "../../mobility/rendering/route";
import type { WalkRegion } from "../data/region";

export function wayPoints({ walks, ways }: WalkRegion, walk: number): Position[] {
  const { first, x, y } = ways.shapes;
  const way = walks.way[walk]!;
  const points: Position[] = [];
  for (let row = first[way]!; row < first[way + 1]!; row++) points.push(degrees(x[row]!, y[row]!));
  return walks.backwards[walk] === 1 ? points.reverse() : points;
}

/** Same layout as `journeyFeatures`, so that one set of map layers draws both. */
export function walkFeatures(region: WalkRegion, walk: number): FeatureCollection {
  const points = wayPoints(region, walk);
  const point = (at: Position, end: string): FeatureCollection["features"][number] => ({
    type: "Feature",
    properties: { end },
    geometry: { type: "Point", coordinates: at },
  });
  return {
    type: "FeatureCollection",
    features: [
      point(points[0]!, "start"),
      point(points.at(-1)!, "destination"),
      {
        type: "Feature",
        properties: {},
        geometry: { type: "LineString", coordinates: points },
      },
    ],
  };
}

export function wayBounds(region: WalkRegion, walk: number): BBox {
  const box: BBox = [180, 90, -180, -90];
  for (const [lon = 0, lat = 0] of wayPoints(region, walk)) {
    box[0] = Math.min(box[0], lon);
    box[1] = Math.min(box[1], lat);
    box[2] = Math.max(box[2], lon);
    box[3] = Math.max(box[3], lat);
  }
  return box;
}
