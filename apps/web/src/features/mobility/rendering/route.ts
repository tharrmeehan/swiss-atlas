/** The selected journey as map data: the way it takes and its stops. */
import type { FeatureCollection } from "geojson";
import { ORIGIN, type Timetable } from "../data/timetable";

export function journeyFeatures(timetable: Timetable, trip: number): FeatureCollection {
  const { trips, journeys, patterns, legs, stops } = timetable;
  const pattern = journeys.pattern[trips.journey[trip]!]!;
  const lines: [number, number][][] = [];
  const features: FeatureCollection["features"] = [];
  for (let row = patterns.first[pattern]!; row < patterns.first[pattern + 1]!; row++) {
    const leg = patterns.leg[row]!;
    if (leg >= 0) {
      const line: [number, number][] = [];
      for (let point = legs.first[leg]!; point < legs.first[leg + 1]!; point++) {
        line.push(degrees(legs.x[point]!, legs.y[point]!));
      }
      lines.push(line);
    }
    const stop = patterns.stop[row]!;
    features.push({
      type: "Feature",
      properties: { name: stops.name(stop) },
      geometry: { type: "Point", coordinates: [stops.lon(stop), stops.lat(stop)] },
    });
  }
  features.push({
    type: "Feature",
    properties: {},
    geometry: { type: "MultiLineString", coordinates: lines },
  });
  return { type: "FeatureCollection", features };
}

/** Web Mercator units relative to `ORIGIN` to longitude and latitude. */
export function degrees(x: number, y: number): [lon: number, lat: number] {
  const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + ORIGIN.y)))) * (180 / Math.PI);
  return [(x + ORIGIN.x) * 360 - 180, lat];
}
