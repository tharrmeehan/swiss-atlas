/** The route of one drive as map data: what is behind the car, and what lies ahead. */
import type { FeatureCollection, Position } from "geojson";
import type { BBox } from "../../../domain/contracts";
import { degrees } from "../../mobility/rendering/route";
import { placeAt, type Drive } from "../engine/drive";

/** Same layers as for other journeys. `metres` are those behind the car. */
export function driveFeatures(drive: Drive, metres: number): FeatureCollection {
  const here = placeAt(drive, metres);
  const [behind, ahead]: [Position[], Position[]] = [[], []];
  drive.along.forEach((distance, row) => {
    (distance <= metres ? behind : ahead).push(degrees(drive.x[row]!, drive.y[row]!));
  });
  const total = drive.metres.at(-1) ?? 0;
  const cut = degrees(here.x, here.y);
  if (metres > 0 && metres < total) {
    behind.push(cut);
    ahead.unshift(cut);
  }
  const line = (part: "done" | "ahead", coordinates: Position[]): FeatureCollection["features"] =>
    coordinates.length < 2
      ? []
      : [{ type: "Feature", properties: { part }, geometry: { type: "LineString", coordinates } }];
  const end = (name: string, row: number): FeatureCollection["features"] => [
    {
      type: "Feature",
      properties: { end: name },
      geometry: { type: "Point", coordinates: degrees(drive.x[row]!, drive.y[row]!) },
    },
  ];
  return {
    type: "FeatureCollection",
    features: [
      ...end("start", 0),
      ...end("destination", drive.x.length - 1),
      ...line("ahead", ahead),
      ...line("done", behind),
    ],
  };
}

export function boundsOf(drive: Drive): BBox {
  const box: BBox = [180, 90, -180, -90];
  drive.x.forEach((x, row) => {
    const [lon, lat] = degrees(x, drive.y[row]!);
    box[0] = Math.min(box[0], lon);
    box[1] = Math.min(box[1], lat);
    box[2] = Math.max(box[2], lon);
    box[3] = Math.max(box[3], lat);
  });
  return box;
}
