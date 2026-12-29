/**
 * Where the walking residents of one commune are at a moment of the modelled day.
 *
 * The result depends only on the moment. The rules at the edges are those of `presence.ts`: a walk
 * runs from its departure up to, but not including, its arrival. The pace is even in between.
 */
import {
  grow,
  lastReached,
  MOVING,
  STANDING,
  type Place,
  type Snapshot,
} from "../../mobility/engine/evaluate";
import type { PopulationRecords } from "../../population/data/records";
import { DAY_MINUTES } from "../../population/engine/presence";
import type { WalkRegion } from "../data/region";

export type Walk = {
  walk: number;
  /** Number of the trip in the population. */
  trip: number;
  /** Minutes of the day. The arrival is exclusive. */
  departure: number;
  arrival: number;
  metres: number;
};

export type Whereabouts =
  | { state: "walking"; walk: Walk; share: number; place: Place }
  /** At the end of the last walk, or at the start of the next one. */
  | { state: "at_activity"; place: Place }
  | { state: "unknown" };

export class WalkEvaluator {
  readonly region: WalkRegion;
  readonly #records: PopulationRecords;
  /** Walks in order of departure. Those of minute m are rows first[m] to first[m + 1]. */
  readonly #order: Uint32Array;
  readonly #first: Uint32Array;
  readonly #longest: number;
  readonly #place: Place = { x: 0, y: 0, heading: 0, state: MOVING };

  constructor(region: WalkRegion, records: PopulationRecords) {
    this.region = region;
    this.#records = records;
    const { walks } = region;
    const { departure, minutes } = records.trip;
    const first = new Uint32Array(DAY_MINUTES + 1);
    let longest = 0;
    for (const trip of walks.trip) {
      first[departure[trip]! + 1]!++;
      longest = Math.max(longest, minutes[trip]!);
    }
    for (let minute = 0; minute < DAY_MINUTES; minute++) first[minute + 1]! += first[minute]!;
    const next = first.slice();
    const order = new Uint32Array(walks.count);
    walks.trip.forEach((trip, walk) => {
      order[next[departure[trip]!]!++] = walk;
    });
    this.#order = order;
    this.#first = first;
    this.#longest = longest;
  }

  /** Fills `target` with everybody on a walk. `trip` holds numbers of trips of the population. */
  snapshot(minute: number, target: Snapshot): void {
    target.instant = minute;
    target.count = 0;
    this.#running(minute, (walk, share) => {
      if (target.count === target.trip.length) grow(target);
      const row = target.count++;
      this.#along(walk, share, this.#place);
      target.trip[row] = this.region.walks.trip[walk]!;
      target.x[row] = this.#place.x;
      target.y[row] = this.#place.y;
      target.heading[row] = this.#place.heading;
      target.state[row] = MOVING;
    });
  }

  /** People on a walk, without looking up their positions. */
  count(minute: number): number {
    let count = 0;
    this.#running(minute, () => count++);
    return count;
  }

  /** Walks under way, and if there are none, the first ones to start after that. */
  candidates(minute: number): number[] {
    const found: number[] = [];
    this.#running(minute, (walk) => found.push(walk));
    if (found.length > 0 || this.#order.length === 0) return found;
    const after = this.#first[Math.min(Math.floor(minute) + 1, DAY_MINUTES)]!;
    const { trip } = this.region.walks;
    const start = (row: number) => this.#records.trip.departure[trip[this.#order[row]!]!]!;
    const begin = after < this.#order.length ? after : 0;
    let end = begin;
    while (end < this.#order.length && start(end) === start(begin)) end++;
    return Array.from(this.#order.subarray(begin, end));
  }

  /** All walks of a resident, in order. */
  walksOf(person: number): Walk[] {
    const { firstTrip } = this.#records.person;
    const walks: Walk[] = [];
    for (let trip = firstTrip[person]!; trip < firstTrip[person + 1]!; trip++) {
      const local = this.localTrip(trip);
      if (local !== null && local.walk >= 0) walks.push(this.#describe(local.walk));
    }
    return walks;
  }

  /** Status and walk of a trip, or `null` when it does not stay inside the commune. */
  localTrip(trip: number): { status: number; walk: number } | null {
    const { count, row, status, walk } = this.region.trips;
    if (count === 0) return null;
    const index = lastReached(row, 0, count - 1, trip);
    return row[index] === trip ? { status: status[index]!, walk: walk[index]! } : null;
  }

  /**
   * One resident at a moment. Before and after a walk they stay at its ends. After any other trip
   * the place is unknown, unless their next trip is a walk again.
   */
  locate(person: number, minute: number): Whereabouts {
    const { firstTrip } = this.#records.person;
    const { departure, minutes } = this.#records.trip;
    let next = firstTrip[person]!;
    const end = firstTrip[person + 1]!;
    while (next < end && departure[next]! <= minute) next++;
    const place: Place = { x: 0, y: 0, heading: 0, state: STANDING };
    const last = next - 1;
    if (last >= firstTrip[person]!) {
      const walk = this.localTrip(last)?.walk ?? -1;
      const share = (minute - departure[last]!) / minutes[last]!;
      if (share < 1) {
        if (walk < 0) return { state: "unknown" };
        this.#along(walk, share, place);
        place.state = MOVING;
        return { state: "walking", walk: this.#describe(walk), share, place };
      }
      if (walk >= 0) {
        this.#along(walk, 1, place);
        return { state: "at_activity", place };
      }
    }
    const ahead = next < end ? (this.localTrip(next)?.walk ?? -1) : -1;
    if (ahead < 0) return { state: "unknown" };
    this.#along(ahead, 0, place);
    return { state: "at_activity", place };
  }

  #describe(walk: number): Walk {
    const { walks, ways } = this.region;
    const trip = walks.trip[walk]!;
    const departure = this.#records.trip.departure[trip]!;
    return {
      walk,
      trip,
      departure,
      arrival: departure + this.#records.trip.minutes[trip]!,
      metres: ways.metres[walks.way[walk]!]!,
    };
  }

  #running(minute: number, visit: (walk: number, share: number) => void): void {
    if (!(minute >= 0 && minute < DAY_MINUTES)) return;
    const { departure, minutes } = this.#records.trip;
    const whole = Math.floor(minute);
    const end = this.#first[whole + 1]!;
    for (let row = this.#first[Math.max(0, whole - this.#longest)]!; row < end; row++) {
      const walk = this.#order[row]!;
      const trip = this.region.walks.trip[walk]!;
      const share = (minute - departure[trip]!) / minutes[trip]!;
      if (share < 1) visit(walk, share);
    }
  }

  /** Point at a share of a walk, which is a share of its distance, too. */
  #along(walk: number, share: number, target: Place): void {
    const { walks, ways } = this.region;
    const { first, x, y, along } = ways.shapes;
    const way = walks.way[walk]!;
    const backwards = walks.backwards[walk] === 1;
    const start = first[way]!;
    const end = first[way + 1]! - 1;
    const distance = along[end]! * (backwards ? 1 - share : share);
    const row = Math.min(lastReached(along, start, end, distance), end - 1);
    const dx = x[row + 1]! - x[row]!;
    const dy = y[row + 1]! - y[row]!;
    const length = along[row + 1]! - along[row]!;
    const part = length > 0 ? Math.min(1, (distance - along[row]!) / length) : 0;
    target.x = x[row]! + dx * part;
    target.y = y[row]! + dy * part;
    target.heading = backwards ? Math.atan2(-dx, dy) : Math.atan2(dx, -dy);
  }
}
