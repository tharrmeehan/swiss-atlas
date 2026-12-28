/** Everything the timetable says about one trip on one service day. */
import { NO_ALIGHTING, NO_BOARDING, type Route, type Timetable } from "../data/timetable";
import type { ServiceCalendar } from "./time";

export type StopCall = {
  stop: number;
  number: number;
  name: string;
  platform: string;
  /** Published minutes as instants. The same at both ends of the journey and without a stay. */
  arrival: number;
  departure: number;
  boarding: boolean;
  alighting: boolean;
  /** Whether the way to the next stop has a path. Always true for the last stop. */
  mapped: boolean;
};

export type Journey = {
  trip: number;
  day: number;
  /** Service day, which can differ from the calendar day after midnight. */
  serviceDate: string;
  route: Route;
  agency: string;
  headsign: string;
  /** Public train number, only for rail. */
  number: number | null;
  calls: StopCall[];
  origin: StopCall;
  destination: StopCall;
};

/** `index` is the stop where the vehicle stands, or that it left last. */
export type Progress =
  | { state: "before" }
  | { state: "finished" }
  | { state: "standing" | "moving"; index: number; call: StopCall; next: StopCall };

export function describeJourney(
  timetable: Timetable,
  calendar: ServiceCalendar,
  trip: number,
  day: number,
): Journey | null {
  const { trips, journeys, patterns, stops, routes, agencies } = timetable;
  if (trip >= trips.count || !timetable.runsOn(trip, day)) return null;
  const journey = trips.journey[trip]!;
  const route = routes[journeys.route[journey]!]!;
  const first = patterns.first[journeys.pattern[journey]!]!;
  const length = patterns.first[journeys.pattern[journey]! + 1]! - first;
  const calls: StopCall[] = [];
  for (let position = 0; position < length; position++) {
    const stop = patterns.stop[first + position]!;
    const [arrival, departure] = publishedMinutes(timetable, calendar, trip, day, position);
    const closed = closedAt(timetable, trip, position);
    calls.push({
      stop,
      number: stops.number[stop]!,
      name: stops.name(stop),
      platform: stops.platform(stop),
      arrival,
      departure,
      boarding: (closed & NO_BOARDING) === 0,
      alighting: (closed & NO_ALIGHTING) === 0,
      mapped: position === length - 1 || patterns.leg[first + position]! >= 0,
    });
  }
  return {
    trip,
    day,
    serviceDate: calendar.date(day),
    route,
    agency: agencies[route.agency]!,
    headsign: journeys.headsign(journey),
    number: trips.number?.[trip] || null,
    calls,
    origin: calls[0]!,
    destination: calls[length - 1]!,
  };
}

export function closedAt(timetable: Timetable, trip: number, position: number): number {
  const { trips, journeys, profiles } = timetable;
  return profiles.closed[profiles.first[journeys.profile[trips.journey[trip]!]!]! + position]!;
}

/** Arrival and departure at a stop, cut to the minute the timetable gives. */
export function publishedMinutes(
  timetable: Timetable,
  calendar: ServiceCalendar,
  trip: number,
  day: number,
  position: number,
): [number, number] {
  const { trips, journeys, profiles } = timetable;
  const row = profiles.first[journeys.profile[trips.journey[trip]!]!]! + position;
  const start = calendar.origin(day) + trips.start[trip]! * 60_000;
  const minute = (second: number) => start + Math.floor(second / 60) * 60_000;
  return [minute(profiles.arrival[row]!), minute(profiles.departure[row]!)];
}

export function progressAt(
  timetable: Timetable,
  calendar: ServiceCalendar,
  journey: Journey,
  instant: number,
): Progress {
  const { trips, journeys, profiles } = timetable;
  const profile = journeys.profile[trips.journey[journey.trip]!]!;
  const first = profiles.first[profile]!;
  const last = profiles.first[profile + 1]! - 1;
  const elapsed = (instant - calendar.origin(journey.day)) / 1000 - trips.start[journey.trip]! * 60;
  if (elapsed < 0) return { state: "before" };
  if (elapsed >= profiles.arrival[last]!) return { state: "finished" };
  let stop = first;
  while (profiles.arrival[stop + 1]! <= elapsed) stop++;
  const index = stop - first;
  return {
    state: elapsed < profiles.departure[stop]! ? "standing" : "moving",
    index,
    call: journey.calls[index]!,
    next: journey.calls[index + 1]!,
  };
}
