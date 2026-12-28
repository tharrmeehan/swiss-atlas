/** Builds small invented timetables in the published file layout. Nothing here is a real service. */
import { parseTimetable, type Timetable } from "../../src/features/mobility/data/timetable";
import { ServiceCalendar } from "../../src/features/mobility/engine/time";
import type { TransitMode } from "../../src/domain/contracts";

export type Point = [lon: number, lat: number];

export type FeedLeg = { points: Point[] } | null;

export type FeedPattern = {
  stops: number[];
  /** One entry per pair of stops. `null` has no path. */
  legs: FeedLeg[];
};

export type FeedTrip = {
  pattern: number;
  /** Published minutes since the start, per stop: [arrival, departure]. */
  times: [arrival: number, departure: number][];
  /** Service minute of the first stop. */
  start: number;
  /** Service days as rows of the calendar. */
  days: number[];
  onRequest?: boolean;
  /** Per stop: 1 forbids boarding, 2 alighting. */
  closed?: number[];
  headsign?: string;
};

export type Feed = {
  mode?: TransitMode;
  dayCount: number;
  stops: { number: number; name: string; at: Point }[];
  patterns: FeedPattern[];
  trips: FeedTrip[];
};

export const DEGREE = 100_000;
const SIZE = { uint8: 1, int16: 2, uint16: 2, int32: 4, uint32: 4 } as const;
type Type = keyof typeof SIZE;
const aligned = (size: number) => Math.ceil(size / 8) * 8;

export function encode(header: object, columns: [string, Type, number[]][]): ArrayBuffer {
  let offset = 0;
  const entries = columns.map(([name, type, values]) => {
    const entry = { name, type, length: values.length, offset, delta: false };
    offset = aligned(offset + values.length * SIZE[type]);
    return entry;
  });
  const text = new TextEncoder().encode(JSON.stringify({ ...header, columns: entries }));
  const base = aligned(4 + text.length);
  const buffer = new ArrayBuffer(base + offset);
  const view = new DataView(buffer);
  view.setUint32(0, text.length, true);
  new Uint8Array(buffer).set(text, 4);
  columns.forEach(([, type, values], column) => {
    const start = base + entries[column]!.offset;
    values.forEach((value, row) => {
      const at = start + row * SIZE[type];
      if (type === "uint8") view.setUint8(at, value);
      else if (type === "int16") view.setInt16(at, value, true);
      else if (type === "uint16") view.setUint16(at, value, true);
      else if (type === "int32") view.setInt32(at, value, true);
      else view.setUint32(at, value, true);
    });
  });
  return buffer;
}

export function encodeFeed(feed: Feed): ArrayBuffer {
  // The published files are sorted by pattern, and the stop index relies on it.
  const trips = [...feed.trips].sort((a, b) => a.pattern - b.pattern || a.start - b.start);
  const legs = feed.patterns.flatMap((pattern) => pattern.legs.filter((leg) => leg !== null));
  const fixed = legs.map((leg) =>
    leg.points.map(([lon, lat]) => [Math.round(lon * DEGREE), Math.round(lat * DEGREE)] as const),
  );
  let used = 0;
  const patternLeg = feed.patterns.flatMap((pattern) => [
    ...pattern.legs.map((leg) => (leg === null ? -1 : used++)),
    -1,
  ]);
  const steps = (axis: 0 | 1) =>
    fixed.flatMap((points) =>
      points.slice(1).map((point, row) => point[axis] - points[row]![axis]),
    );
  const rows = trips.map((_, row) => row);
  const width = Math.ceil(feed.dayCount / 8);
  return encode(
    {
      schemaVersion: "1.0",
      mode: feed.mode ?? "rail",
      stopNames: feed.stops.map((stop) => stop.name),
      platforms: [""],
      headsigns: trips.map((trip) => trip.headsign ?? ""),
      agencies: ["Testbahn"],
      routes: [false, true].map((onRequest) => ({
        id: onRequest ? "Q" : "R",
        name: onRequest ? "Q9" : "S1",
        category: "",
        type: 109,
        agency: 0,
        onRequest,
      })),
    },
    [
      ["stopNumber", "uint32", feed.stops.map((stop) => stop.number)],
      ["stopName", "uint16", feed.stops.map((_, row) => row)],
      ["stopPlatform", "uint16", feed.stops.map(() => 0)],
      ["stopLon", "int32", feed.stops.map((stop) => Math.round(stop.at[0] * DEGREE))],
      ["stopLat", "int32", feed.stops.map((stop) => Math.round(stop.at[1] * DEGREE))],
      ["patternLength", "uint8", feed.patterns.map((pattern) => pattern.stops.length)],
      ["patternStop", "uint16", feed.patterns.flatMap((pattern) => pattern.stops)],
      ["patternLeg", "int32", patternLeg],
      ["legLon", "int32", fixed.map((points) => points[0]![0])],
      ["legLat", "int32", fixed.map((points) => points[0]![1])],
      ["legSteps", "uint16", fixed.map((points) => points.length - 1)],
      ["stepLon", "int16", steps(0)],
      ["stepLat", "int16", steps(1)],
      ["journeyPattern", "uint16", trips.map((trip) => trip.pattern)],
      ["journeyProfile", "uint16", rows],
      ["journeyRoute", "uint16", trips.map((trip) => (trip.onRequest ? 1 : 0))],
      ["journeyHeadsign", "uint16", rows],
      ["profileLength", "uint8", trips.map((trip) => trip.times.length)],
      [
        "profileRun",
        "uint16",
        trips.flatMap(({ times }) => times.map(([at], row) => at - (times[row - 1]?.[1] ?? at))),
      ],
      ["profileDwell", "uint16", trips.flatMap(({ times }) => times.map(([at, go]) => go - at))],
      [
        "profileClosed",
        "uint8",
        trips.flatMap(({ times, closed }) => closed ?? times.map(() => 0)),
      ],
      ["tripJourney", "uint8", rows],
      ["tripStart", "uint16", trips.map((trip) => trip.start)],
      ["tripDays", "uint16", rows],
      ["tripNumber", "uint32", rows.map((row) => 100 + row)],
      [
        "dayBits",
        "uint8",
        trips.flatMap(({ days }) =>
          Array.from({ length: width }, (_, byte) =>
            days
              .filter((day) => day >> 3 === byte)
              .reduce((bits, day) => bits | (128 >> (day & 7)), 0),
          ),
        ),
      ],
    ],
  );
}

export const parseFeed = (feed: Feed): Timetable => parseTimetable(encodeFeed(feed), feed.dayCount);

/** Two weeks from Monday 4 January 2027. */
export const calendar = new ServiceCalendar("Europe/Berlin", "2027-01-04", "2027-01-17");

/** Three stops on a line that turns north at the middle one. */
export const STOPS: Feed["stops"] = [
  { number: 8500001, name: "Adorf", at: [8, 47] },
  { number: 8500002, name: "Beheim", at: [8.1, 47] },
  { number: 8500003, name: "Cestadt", at: [8.1, 47.05] },
];
export const LINE: FeedPattern = {
  stops: [0, 1, 2],
  legs: [{ points: [STOPS[0]!.at, STOPS[1]!.at] }, { points: [STOPS[1]!.at, STOPS[2]!.at] }],
};
