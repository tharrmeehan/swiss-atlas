/**
 * Where every scheduled trip is at an instant.
 *
 * The result depends only on the timetable and the instant. An index per service day narrows the
 * search, but keeps no state between calls, so playing and seeking give the same answer.
 *
 * Rules at the edges: a trip runs from the departure at its first stop up to, but not including, the
 * arrival at its last one. It stands from an arrival up to, but not including, the departure.
 */
import type { Timetable } from "../data/timetable";
import type { ServiceCalendar } from "./time";

const BUCKET_S = 600;

/** Trips of one service day, by the ten-minute slots in which they run. */
type DayIndex = { origin: number; first: Uint32Array; trips: Uint32Array };

export const MOVING = 0;
export const STANDING = 1;

/** Reused between frames. Only the first `count` rows are valid. */
export type Snapshot = {
  instant: number;
  /** Trips with a position. */
  count: number;
  trip: Uint32Array;
  day: Uint16Array;
  x: Float32Array;
  y: Float32Array;
  /** Direction of travel in radians, clockwise from north. */
  heading: Float32Array;
  state: Uint8Array;
};

export type Totals = {
  moving: number;
  standing: number;
  /** Running, but on a part of the journey without a path. */
  unmapped: number;
  /** Planned, but driven only when somebody books. Never shown as a vehicle. */
  onRequest: number;
};

export type Place = { x: number; y: number; heading: number; state: number };

export function emptySnapshot(size = 1024): Snapshot {
  return {
    instant: NaN,
    count: 0,
    trip: new Uint32Array(size),
    day: new Uint16Array(size),
    x: new Float32Array(size),
    y: new Float32Array(size),
    heading: new Float32Array(size),
    state: new Uint8Array(size),
  };
}

export class Evaluator {
  readonly timetable: Timetable;
  readonly #calendar: ServiceCalendar;
  /** How many earlier service days can still be running after midnight. */
  readonly #lookBack: number;
  readonly #days = new Map<number, DayIndex>();
  readonly #place: Place = { x: 0, y: 0, heading: 0, state: MOVING };

  constructor(timetable: Timetable, calendar: ServiceCalendar, latestMinute: number) {
    this.timetable = timetable;
    this.#calendar = calendar;
    // One hour more, because the two days on which clocks change begin an hour off.
    this.#lookBack = Math.ceil((latestMinute + 60) / 1440);
  }

  /** Calls back for every trip running at an instant, with its service day and elapsed seconds. */
  forEachRunning(
    instant: number,
    visit: (trip: number, day: number, elapsed: number) => void,
  ): void {
    const { trips, journeys, profiles } = this.timetable;
    const today = this.#calendar.dayAt(instant);
    // The day after can matter too: with the clock change, its origin may lie before midnight.
    for (let day = today - this.#lookBack; day <= today + 1; day++) {
      if (day < 0 || day >= this.#calendar.dayCount) continue;
      const index = this.#day(day);
      const second = (instant - index.origin) / 1000;
      const bucket = Math.floor(second / BUCKET_S);
      if (bucket < 0 || bucket + 1 >= index.first.length) continue;
      for (let row = index.first[bucket]!; row < index.first[bucket + 1]!; row++) {
        const trip = index.trips[row]!;
        const elapsed = second - trips.start[trip]! * 60;
        if (elapsed < 0) continue;
        const profile = journeys.profile[trips.journey[trip]!]!;
        if (elapsed < profiles.arrival[profiles.first[profile + 1]! - 1]!) {
          visit(trip, day, elapsed);
        }
      }
    }
  }

  /** Fills `target` with every trip that has a position, and counts the others. */
  snapshot(instant: number, target: Snapshot): Totals {
    const totals: Totals = { moving: 0, standing: 0, unmapped: 0, onRequest: 0 };
    const { trips, journeys, routes } = this.timetable;
    target.instant = instant;
    target.count = 0;
    this.forEachRunning(instant, (trip, day, elapsed) => {
      if (routes[journeys.route[trips.journey[trip]!]!]!.onRequest) {
        totals.onRequest++;
        return;
      }
      if (!this.locate(trip, elapsed, this.#place)) {
        totals.unmapped++;
        return;
      }
      if (this.#place.state === MOVING) totals.moving++;
      else totals.standing++;
      if (target.count === target.trip.length) grow(target);
      const row = target.count++;
      target.trip[row] = trip;
      target.day[row] = day;
      target.x[row] = this.#place.x;
      target.y[row] = this.#place.y;
      target.heading[row] = this.#place.heading;
      target.state[row] = this.#place.state;
    });
    return totals;
  }

  /** Position of one trip, or `false` where its journey has no path. */
  locate(trip: number, elapsed: number, target: Place): boolean {
    const { trips, journeys, profiles, patterns } = this.timetable;
    const journey = trips.journey[trip]!;
    const times = profiles.first[journeys.profile[journey]!]!;
    const stops = patterns.first[journeys.pattern[journey]!]!;
    const last = patterns.first[journeys.pattern[journey]! + 1]! - stops - 1;
    const stop = lastReached(profiles.arrival, times, times + last, elapsed) - times;
    const departure = profiles.departure[times + stop]!;
    if (elapsed < departure || stop === last) {
      target.state = STANDING;
      const next = stop < last ? patterns.leg[stops + stop]! : -1;
      if (next >= 0) return this.#along(next, 0, target);
      const previous = stop > 0 ? patterns.leg[stops + stop - 1]! : -1;
      return previous >= 0 && this.#along(previous, 1, target);
    }
    target.state = MOVING;
    const leg = patterns.leg[stops + stop]!;
    if (leg < 0) return false;
    // Two stops never share a second, so the duration is positive.
    const duration = profiles.arrival[times + stop + 1]! - departure;
    return this.#along(leg, (elapsed - departure) / duration, target);
  }

  /** Point at a share of a leg. The vehicle is assumed to move evenly between two stops. */
  #along(leg: number, share: number, target: Place): boolean {
    const { first, x, y, along } = this.timetable.legs;
    const start = first[leg]!;
    const end = first[leg + 1]! - 1;
    const distance = share * along[end]!;
    const row = Math.min(lastReached(along, start, end, distance), end - 1);
    const dx = x[row + 1]! - x[row]!;
    const dy = y[row + 1]! - y[row]!;
    const length = along[row + 1]! - along[row]!;
    const part = length > 0 ? Math.min(1, (distance - along[row]!) / length) : 0;
    target.x = x[row]! + dx * part;
    target.y = y[row]! + dy * part;
    target.heading = Math.atan2(dx, -dy);
    return true;
  }

  #day(day: number): DayIndex {
    let index = this.#days.get(day);
    if (!index) {
      index = this.#build(day);
      this.#days.set(day, index);
      // Playing needs three days at once. Keep a few more, but not a whole year.
      const oldest = this.#days.keys().next().value;
      if (this.#days.size > 8 && oldest !== undefined) this.#days.delete(oldest);
    }
    return index;
  }

  #build(day: number): DayIndex {
    const { trips, journeys, profiles, runsOn } = this.timetable;
    const running: number[] = [];
    const counts: number[] = [];
    const span = (trip: number): [number, number] => {
      const start = trips.start[trip]! * 60;
      const profile = journeys.profile[trips.journey[trip]!]!;
      const end = start + profiles.arrival[profiles.first[profile + 1]! - 1]!;
      return [Math.floor(start / BUCKET_S), Math.floor(end / BUCKET_S)];
    };
    for (let trip = 0; trip < trips.count; trip++) {
      if (!runsOn(trip, day)) continue;
      running.push(trip);
      const [from, to] = span(trip);
      while (counts.length <= to) counts.push(0);
      for (let bucket = from; bucket <= to; bucket++) counts[bucket]!++;
    }
    const first = new Uint32Array(counts.length + 1);
    counts.forEach((count, bucket) => {
      first[bucket + 1] = first[bucket]! + count;
    });
    const next = first.slice();
    const rows = new Uint32Array(first[counts.length]!);
    for (const trip of running) {
      const [from, to] = span(trip);
      for (let bucket = from; bucket <= to; bucket++) rows[next[bucket]!++] = trip;
    }
    return { origin: this.#calendar.origin(day), first, trips: rows };
  }
}

/** Last row in [low, high] whose value is not above `target`. Row `low` always qualifies. */
export function lastReached(
  values: ArrayLike<number>,
  low: number,
  high: number,
  target: number,
): number {
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (values[middle]! <= target) low = middle;
    else high = middle - 1;
  }
  return low;
}

export function grow(snapshot: Snapshot): void {
  const larger = emptySnapshot(snapshot.trip.length * 2);
  for (const key of ["trip", "day", "x", "y", "heading", "state"] as const) {
    larger[key].set(snapshot[key]);
    Object.assign(snapshot, { [key]: larger[key] });
  }
}
