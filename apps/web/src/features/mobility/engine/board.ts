/** Scheduled departures and arrivals at a place, and trips per time of day. */
import { NO_ALIGHTING, NO_BOARDING, type Route, type Timetable } from "../data/timetable";
import type { TransitMode } from "../../../domain/contracts";
import { closedAt, publishedMinutes } from "./journey";
import type { ServiceCalendar } from "./time";

export type BoardKind = "departures" | "arrivals";

export type BoardRow = {
  mode: TransitMode;
  trip: number;
  day: number;
  time: number;
  route: Route;
  /** Destination for departures, origin for arrivals. */
  place: string;
  platform: string;
};

/** Finds the calls at a place. Building it once per mode replaces a scan of every pattern. */
export class StopIndex {
  readonly #timetable: Timetable;
  /** National number → rows in the flat pattern list. */
  readonly #calls = new Map<number, number[]>();
  /** Trips of pattern p are rows first[p] to first[p + 1]. */
  readonly #firstTrip: Uint32Array;
  readonly #patternOf: Uint32Array;

  constructor(timetable: Timetable) {
    this.#timetable = timetable;
    const { patterns, stops, trips, journeys } = timetable;
    this.#patternOf = new Uint32Array(patterns.stop.length);
    for (let pattern = 0; pattern < patterns.count; pattern++) {
      for (let row = patterns.first[pattern]!; row < patterns.first[pattern + 1]!; row++) {
        this.#patternOf[row] = pattern;
        const number = stops.number[patterns.stop[row]!]!;
        const rows = this.#calls.get(number);
        if (rows) rows.push(row);
        else this.#calls.set(number, [row]);
      }
    }
    // Trips are sorted by journey and journeys by pattern.
    this.#firstTrip = new Uint32Array(patterns.count + 1);
    for (let trip = 0; trip < trips.count; trip++) {
      this.#firstTrip[journeys.pattern[trips.journey[trip]!]! + 1]!++;
    }
    for (let pattern = 0; pattern < patterns.count; pattern++) {
      this.#firstTrip[pattern + 1]! += this.#firstTrip[pattern]!;
    }
  }

  serves(number: number): boolean {
    return this.#calls.has(number);
  }

  /**
   * The next calls from an instant on, in order of time, within `horizon` milliseconds. Departures
   * nobody may board and arrivals nobody may leave are not listed.
   */
  next(
    number: number,
    kind: BoardKind,
    calendar: ServiceCalendar,
    instant: number,
    horizon: number,
  ): BoardRow[] {
    const { patterns, trips, journeys, stops, routes, mode } = this.#timetable;
    const rows: BoardRow[] = [];
    const today = calendar.dayAt(instant);
    // A board shows whole minutes, so a departure in the current minute still counts.
    const from = Math.floor(instant / 60_000) * 60_000;
    for (const call of this.#calls.get(number) ?? []) {
      const pattern = this.#patternOf[call]!;
      const first = patterns.first[pattern]!;
      const last = patterns.first[pattern + 1]! - 1;
      if (call === (kind === "departures" ? last : first)) continue;
      const forbidden = kind === "departures" ? NO_BOARDING : NO_ALIGHTING;
      for (let trip = this.#firstTrip[pattern]!; trip < this.#firstTrip[pattern + 1]!; trip++) {
        if (closedAt(this.#timetable, trip, call - first) & forbidden) continue;
        for (let day = today - 2; day <= today + 1; day++) {
          if (day < 0 || day >= calendar.dayCount) continue;
          const [arrival, departure] = publishedMinutes(
            this.#timetable,
            calendar,
            trip,
            day,
            call - first,
          );
          const time = kind === "departures" ? departure : arrival;
          if (time < from || time >= from + horizon || !this.#timetable.runsOn(trip, day)) continue;
          const journey = trips.journey[trip]!;
          const end = patterns.stop[kind === "departures" ? last : first]!;
          rows.push({
            mode,
            trip,
            day,
            time,
            route: routes[journeys.route[journey]!]!,
            place: (kind === "departures" && journeys.headsign(journey)) || stops.name(end),
            platform: stops.platform(patterns.stop[call]!),
          });
        }
      }
    }
    return rows.sort((a, b) => a.time - b.time || a.route.name.localeCompare(b.route.name));
  }
}

export const ACTIVITY_MINUTES = 1440;

/**
 * Trips running at the start of every minute of a local day, without on-request services. The days on
 * which clocks change are 23 or 25 hours long; their 1440 parts are then a little shorter or longer.
 */
export function activity(
  timetable: Timetable,
  calendar: ServiceCalendar,
  day: number,
): Uint32Array {
  const { trips, journeys, profiles, routes, runsOn } = timetable;
  const from = calendar.midnight(day);
  const width = (calendar.midnight(day + 1) - from) / ACTIVITY_MINUTES;
  const change = new Int32Array(ACTIVITY_MINUTES + 1);
  for (let service = day - 2; service <= day + 1; service++) {
    if (service < 0 || service >= calendar.dayCount) continue;
    const shift = calendar.origin(service) - from;
    for (let trip = 0; trip < trips.count; trip++) {
      if (!runsOn(trip, service)) continue;
      const journey = trips.journey[trip]!;
      if (routes[journeys.route[journey]!]!.onRequest) continue;
      const start = shift + trips.start[trip]! * 60_000;
      const profile = journeys.profile[journey]!;
      const end = start + profiles.arrival[profiles.first[profile + 1]! - 1]! * 1000;
      // Bins whose starting instant lies in [start, end).
      const low = Math.max(0, Math.ceil(start / width));
      const high = Math.min(ACTIVITY_MINUTES, Math.ceil(end / width));
      if (low >= high) continue;
      change[low]!++;
      change[high]!--;
    }
  }
  const result = new Uint32Array(ACTIVITY_MINUTES);
  let running = 0;
  for (let bin = 0; bin < ACTIVITY_MINUTES; bin++) {
    running += change[bin]!;
    result[bin] = running;
  }
  return result;
}
