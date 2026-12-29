/**
 * One mode's timetable for the whole validity of the feed, ready for the engine.
 *
 * Tables refer to each other by row: trip → journey → pattern (stops, legs) and profile (times).
 * A leg is the way from one stop to the next, shared by every pattern that uses it.
 */
import { z } from "zod";
import type { TransitMode } from "../../../domain/contracts";
import { eventSeconds } from "../engine/profile";
import { readContainer, type Container } from "../../../domain/container";

export const timetableHeaderSchema = z.object({
  schemaVersion: z.literal("1.0"),
  mode: z.enum(["rail", "tram", "bus", "ferry", "cableway"]),
  stopNames: z.array(z.string()),
  platforms: z.array(z.string()),
  headsigns: z.array(z.string()),
  agencies: z.array(z.string()),
  routes: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      category: z.string(),
      type: z.number().int(),
      agency: z.number().int(),
      onRequest: z.boolean(),
    }),
  ),
});

export type Route = z.infer<typeof timetableHeaderSchema>["routes"][number];

type Ints = ArrayLike<number>;

/** Leg shapes in Web Mercator units relative to `ORIGIN`, which keeps 32-bit floats exact to 2 cm. */
export type Legs = {
  readonly count: number;
  /** Points of leg l are rows first[l] to first[l + 1]. */
  readonly first: Uint32Array;
  readonly x: Float32Array;
  readonly y: Float32Array;
  /** Distance from the start of the leg, in the same units. */
  readonly along: Float32Array;
};

export type Timetable = {
  readonly mode: TransitMode;
  readonly stops: {
    readonly count: number;
    /** National number of the place, shared by all its platforms. */
    readonly number: Ints;
    readonly name: (stop: number) => string;
    readonly platform: (stop: number) => string;
    readonly lon: (stop: number) => number;
    readonly lat: (stop: number) => number;
  };
  /** Stop list and legs of pattern p are rows first[p] to first[p + 1]. The last leg is -1. */
  readonly patterns: {
    readonly count: number;
    readonly first: Uint32Array;
    readonly stop: Ints;
    readonly leg: Ints;
  };
  /** Seconds after the start of the trip, one row per stop. See `eventSeconds`. */
  readonly profiles: {
    readonly first: Uint32Array;
    readonly arrival: Int32Array;
    readonly departure: Int32Array;
    /** `NO_BOARDING` and `NO_ALIGHTING` flags. */
    readonly closed: Ints;
  };
  readonly journeys: {
    readonly count: number;
    readonly pattern: Ints;
    readonly profile: Ints;
    readonly route: Ints;
    readonly headsign: (journey: number) => string;
  };
  readonly trips: {
    readonly count: number;
    readonly journey: Ints;
    /** Minutes after the origin of the service day. */
    readonly start: Ints;
    readonly number: Ints | null;
  };
  readonly routes: readonly Route[];
  readonly agencies: readonly string[];
  readonly legs: Legs;
  readonly runsOn: (trip: number, day: number) => boolean;
};

/** Calls that are not open to everybody, for example an international train's first Swiss stop. */
export const NO_BOARDING = 1;
export const NO_ALIGHTING = 2;

export const ORIGIN = mercator(8.2, 46.8);
const DEGREE = 100_000;

/** Longitude and latitude to Web Mercator, where the world is one unit wide. */
export function mercator(lon: number, lat: number): { x: number; y: number } {
  const sine = Math.sin((lat * Math.PI) / 180);
  return {
    x: (lon + 180) / 360,
    y: 0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI),
  };
}

export function parseTimetable(buffer: ArrayBuffer, dayCount: number): Timetable {
  const { header, column } = readContainer(buffer, timetableHeaderSchema);
  const stopName = column("stopName");
  const platform = column("stopPlatform");
  const lon = column("stopLon");
  const lat = column("stopLat");
  const patternFirst = positions(column("patternLength"));
  const profileFirst = positions(column("profileLength"));
  const headsign = column("journeyHeadsign");
  const days = column("tripDays");
  const bits = column("dayBits");
  const width = Math.ceil(dayCount / 8);
  const journey = column("tripJourney");
  return {
    mode: header.mode,
    stops: {
      count: stopName.length,
      number: column("stopNumber"),
      name: (stop) => header.stopNames[stopName[stop]!]!,
      platform: (stop) => header.platforms[platform[stop]!]!,
      lon: (stop) => lon[stop]! / DEGREE,
      lat: (stop) => lat[stop]! / DEGREE,
    },
    patterns: {
      count: patternFirst.length - 1,
      first: patternFirst,
      stop: column("patternStop"),
      leg: column("patternLeg"),
    },
    profiles: {
      first: profileFirst,
      ...eventSeconds(profileFirst, column("profileRun"), column("profileDwell")),
      closed: column("profileClosed"),
    },
    journeys: {
      count: headsign.length,
      pattern: column("journeyPattern"),
      profile: column("journeyProfile"),
      route: column("journeyRoute"),
      headsign: (row) => header.headsigns[headsign[row]!]!,
    },
    trips: {
      count: journey.length,
      journey,
      start: column("tripStart"),
      number: header.mode === "rail" ? column("tripNumber") : null,
    },
    routes: header.routes,
    agencies: header.agencies,
    legs: lineShapes(column, "leg", DEGREE),
    runsOn: (trip, day) =>
      day >= 0 &&
      day < dayCount &&
      (bits[days[trip]! * width + (day >> 3)]! & (128 >> (day & 7))) !== 0,
  };
}

/** Lengths to first rows, with the total at the end. */
export function positions(lengths: Ints): Uint32Array {
  const first = new Uint32Array(lengths.length + 1);
  for (let index = 0; index < lengths.length; index++) {
    first[index + 1] = first[index]! + lengths[index]!;
  }
  return first;
}

/** Lines written by `add_lines` in `columns.py`, in parts of a degree. */
export function lineShapes(
  column: Container<unknown>["column"],
  name: string,
  degree: number,
): Legs {
  const lon = column(`${name}Lon`);
  const lat = column(`${name}Lat`);
  const steps = column(`${name}Steps`);
  const stepLon = column("stepLon");
  const stepLat = column("stepLat");
  const count = lon.length;
  const first = new Uint32Array(count + 1);
  const total = stepLon.length + count;
  const x = new Float32Array(total);
  const y = new Float32Array(total);
  const along = new Float32Array(total);
  let row = 0;
  let step = 0;
  for (let leg = 0; leg < count; leg++) {
    first[leg] = row;
    let currentLon = lon[leg]!;
    let currentLat = lat[leg]!;
    let distance = 0;
    for (let index = 0; index <= steps[leg]!; index++) {
      if (index > 0) {
        currentLon += stepLon[step]!;
        currentLat += stepLat[step]!;
        step++;
      }
      const point = mercator(currentLon / degree, currentLat / degree);
      x[row] = point.x - ORIGIN.x;
      y[row] = point.y - ORIGIN.y;
      if (index > 0) distance += Math.hypot(x[row]! - x[row - 1]!, y[row]! - y[row - 1]!);
      along[row] = distance;
      row++;
    }
  }
  first[count] = row;
  return { count, first, x, y, along };
}
