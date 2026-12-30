/**
 * Builds map GeoJSON for comparing a rider's baseline and scenario transit itineraries.
 *
 * Uses the existing `journey` GeoJSON source in `features/map/style.ts`:
 * - `part: "ghost"` draws a muted dashed ghost line for the former baseline route.
 * - Normal lines draw the active/replacement route in its authentic published line colour.
 */
import type { FeatureCollection } from "geojson";
import type { Timetable } from "../../mobility/data/timetable";
import { degrees } from "../../mobility/rendering/route";
import type { TransitItinerary, TransitLeg } from "../engine/transit";

export type CompareMode = "baseline" | "scenario" | "difference";

/** Extracts the exact rail geometry between boardPosition and alightPosition of one leg. */
function legCoordinates(timetable: Timetable, leg: TransitLeg): [number, number][][] {
  const { trips, journeys, patterns, legs, stops } = timetable;
  const pattern = journeys.pattern[trips.journey[leg.trip]!]!;
  const first = patterns.first[pattern]!;
  const lines: [number, number][][] = [];

  for (let pos = leg.boardPosition; pos < leg.alightPosition; pos++) {
    const legId = patterns.leg[first + pos]!;
    if (legId >= 0) {
      const line: [number, number][] = [];
      for (let pt = legs.first[legId]!; pt < legs.first[legId + 1]!; pt++) {
        line.push(degrees(legs.x[pt]!, legs.y[pt]!));
      }
      if (line.length >= 2) lines.push(line);
    } else {
      // Fallback straight segment if one leg has no mapped path.
      const a = patterns.stop[first + pos]!;
      const b = patterns.stop[first + pos + 1]!;
      lines.push([
        [stops.lon(a), stops.lat(a)],
        [stops.lon(b), stops.lat(b)],
      ]);
    }
  }
  return lines;
}

function addItinerary(
  features: FeatureCollection["features"],
  timetable: Timetable,
  itinerary: TransitItinerary,
  part: "active" | "ghost",
): void {
  const { trips, journeys, patterns, stops } = timetable;
  const coords: [number, number][][] = [];
  for (const leg of itinerary.legs) {
    coords.push(...legCoordinates(timetable, leg));
    const pattern = journeys.pattern[trips.journey[leg.trip]!]!;
    const first = patterns.first[pattern]!;
    const boardStop = patterns.stop[first + leg.boardPosition]!;
    const alightStop = patterns.stop[first + leg.alightPosition]!;
    features.push({
      type: "Feature",
      properties: { name: stops.name(boardStop), end: "origin", part },
      geometry: { type: "Point", coordinates: [stops.lon(boardStop), stops.lat(boardStop)] },
    });
    features.push({
      type: "Feature",
      properties: { name: stops.name(alightStop), end: "destination", part },
      geometry: { type: "Point", coordinates: [stops.lon(alightStop), stops.lat(alightStop)] },
    });
  }
  if (coords.length > 0) {
    features.push({
      type: "Feature",
      properties: { part },
      geometry: { type: "MultiLineString", coordinates: coords },
    });
  }
}

export function comparisonFeatures(
  timetable: Timetable,
  baseline: TransitItinerary | null,
  scenario: TransitItinerary | null,
  mode: CompareMode,
): FeatureCollection | null {
  const features: FeatureCollection["features"] = [];
  if (mode === "baseline") {
    if (baseline) addItinerary(features, timetable, baseline, "active");
  } else if (mode === "scenario") {
    if (scenario) addItinerary(features, timetable, scenario, "active");
  } else {
    // Difference: ghost baseline route + solid replacement route.
    if (baseline) addItinerary(features, timetable, baseline, "ghost");
    if (scenario) addItinerary(features, timetable, scenario, "active");
  }
  return features.length > 0 ? { type: "FeatureCollection", features } : null;
}
