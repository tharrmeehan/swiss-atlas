/**
 * Where every simulated car is at a moment of the modelled day, and how roads are used.
 *
 * Results depend only on the moment and the run. The journeys of the whole day are known from the
 * start; their routes arrive in parts of the day. A journey may be in two of them and still counts
 * once, because every journey belongs to the first part that brought it.
 *
 * Rules at the edges: a journey runs from its departure up to, but not including, its arrival. A car
 * is on an edge from entering it up to, but not including, leaving it. That includes waiting at the
 * end.
 */
import {
  grow,
  lastReached,
  MOVING,
  STANDING,
  type Place,
  type Snapshot,
} from "../../mobility/engine/evaluate";
import { SHARE, type RoadRecords } from "../data/roads";
import type { RouteShard, Run } from "../data/shard";

/** `limited`: the same cars with a made-up limit at one place. */
export type RunName = "free" | "limited";

export type CarState =
  | "moving"
  /** At a junction or signal. */
  | "junction"
  /** In the queue of the second run. */
  | "queue";

export type Position = {
  journey: number;
  /** Place of the edge in the route, and the edge itself. */
  ordinal: number;
  edge: number;
  state: CarState;
  /** Metres driven so far. */
  metres: number;
  /** Milliseconds spent waiting so far. */
  waited: number;
  place: Place;
};

export type Totals = {
  driving: number;
  /** Standing in the queue of the second run. */
  queueing: number;
  /** Driving, but the part of the day with their routes is not there. */
  missing: number;
};

export type EdgeUse = {
  /** Cars on the edge now, and how many of them wait at its end. */
  now: number;
  waiting: number;
  /** Times a car entered in the window. A car that comes twice counts twice. */
  entries: number;
  /** Driven in the window, with parts of the edge at both ends of it. */
  metres: number;
  /** Milliseconds cars stood in the queue at its end within the window. */
  delay: number;
};

type Route = { shard: RouteShard; run: Run; low: number; high: number };

export class DriveEvaluator {
  readonly roads: RoadRecords;
  readonly #shards: RouteShard[] = [];
  /** Shard and route of each journey, or -1. */
  readonly #shardOf: Int16Array;
  readonly #routeOf: Int32Array;
  /** Journeys by departure, and the longest time from a departure to the latest arrival. */
  readonly #order: Uint32Array;
  readonly #departures: Float64Array;
  readonly #longest: number;
  readonly #place: Place = { x: 0, y: 0, heading: 0, state: MOVING };

  constructor(roads: RoadRecords) {
    this.roads = roads;
    const { count, departure, planned } = roads.journeys;
    this.#shardOf = new Int16Array(count).fill(-1);
    this.#routeOf = new Int32Array(count).fill(-1);
    this.#order = Uint32Array.from({ length: count }, (_, index) => index).sort(
      (a, b) => departure[a]! - departure[b]! || a - b,
    );
    this.#departures = Float64Array.from(this.#order, (journey) => departure[journey]!);
    let longest = 0;
    for (let row = 0; row < count; row++) {
      longest = Math.max(longest, planned[row]! - departure[row]!);
    }
    this.#longest = longest;
  }

  add(shard: RouteShard): void {
    const number = this.#shards.push(shard) - 1;
    for (let route = 0; route < shard.count; route++) {
      const journey = shard.journey[route]!;
      if (this.#shardOf[journey]! >= 0) continue;
      this.#shardOf[journey] = number;
      this.#routeOf[journey] = route;
    }
  }

  has(journey: number): boolean {
    return (this.#shardOf[journey] ?? -1) >= 0;
  }

  arrival(journey: number, run: RunName): number {
    const { arrival, limitedArrival } = this.roads.journeys;
    return (run === "free" ? arrival : limitedArrival)[journey]!;
  }

  /** Journeys under way at some moment in [from, to], in order of departure. */
  forEachBetween(from: number, to: number, run: RunName, visit: (journey: number) => void): void {
    const count = this.#order.length;
    if (count === 0) return;
    let row = this.#after(from - this.#longest - 1);
    for (; row < count && this.#departures[row]! <= to; row++) {
      const journey = this.#order[row]!;
      if (this.arrival(journey, run) > from) visit(journey);
    }
  }

  /** Fills `target` with every car that drives, except those that wait in a queue. */
  snapshot(now: number, run: RunName, target: Snapshot): Totals {
    const totals: Totals = { driving: 0, queueing: 0, missing: 0 };
    target.instant = now;
    target.count = 0;
    this.forEachBetween(now, now, run, (journey) => {
      totals.driving++;
      const route = this.#route(journey, run);
      if (!route) {
        totals.missing++;
        return;
      }
      const row = this.#rowAt(route, now);
      const state = stateAt(route, row, now);
      if (state === "queue") {
        totals.queueing++;
        return;
      }
      if (target.count === target.trip.length) grow(target);
      const slot = target.count++;
      this.#locate(route, row, now, this.#place);
      target.trip[slot] = journey;
      target.x[slot] = this.#place.x;
      target.y[slot] = this.#place.y;
      target.heading[slot] = this.#place.heading;
      target.state[slot] = state === "moving" ? MOVING : STANDING;
    });
    return totals;
  }

  /** Cars that have arrived before the plan says so and wait at their destination. */
  early(now: number, run: RunName): number {
    const { planned } = this.roads.journeys;
    const count = this.#order.length;
    let early = 0;
    for (
      let row = this.#after(now - this.#longest - 1);
      row < count && this.#departures[row]! <= now;
      row++
    ) {
      const journey = this.#order[row]!;
      if (this.arrival(journey, run) <= now && now < planned[journey]!) early++;
    }
    return early;
  }

  /** One journey at a moment. Before and after it, the car stands at its ends. */
  locate(journey: number, now: number, run: RunName): Position | null {
    const route = this.#route(journey, run);
    if (!route) return null;
    const { shard, low } = route;
    const place: Place = { x: 0, y: 0, heading: 0, state: MOVING };
    const start = this.roads.journeys.departure[journey]!;
    const clock = Math.max(start, Math.min(now, this.arrival(journey, run)));
    const row = this.#rowAt(route, clock);
    const running = start <= now && now < this.arrival(journey, run);
    const state = running ? stateAt(route, row, clock) : "moving";
    this.#locate(route, row, clock, place);
    place.state = running && state === "moving" ? MOVING : STANDING;
    let metres = 0;
    let waited = 0;
    for (let index = low; index <= row; index++) {
      const done = partDone(route, index, clock);
      metres += this.#metres(shard, index) * done;
      const reached = route.run.enter[index]! + shard.moving[index]!;
      waited += Math.max(0, Math.min(clock, route.run.exit[index]!) - reached);
    }
    return { journey, ordinal: row - low, edge: shard.edge[row]!, state, metres, waited, place };
  }

  /** Edges of a journey in order, with the times of a run. */
  routeOf(journey: number, run: RunName): Route | null {
    return this.#route(journey, run);
  }

  /** Metres a car drives on one row of a route. */
  metresOf(shard: RouteShard, row: number): number {
    return this.#metres(shard, row);
  }

  /** Calls back whenever a car entered an edge in (from, to]. */
  forEachEntry(
    from: number,
    to: number,
    run: RunName,
    visit: (edge: number, journey: number) => void,
  ): void {
    this.forEachBetween(from, to, run, (journey) => {
      const route = this.#route(journey, run);
      if (!route) return;
      const { enter } = route.run;
      let row = enter[route.low]! > from ? route.low : this.#rowAt(route, from) + 1;
      for (; row < route.high && enter[row]! <= to; row++) visit(route.shard.edge[row]!, journey);
    });
  }

  /** Distance all cars drove in a window, in metres. */
  metresBetween(from: number, to: number, run: RunName): number {
    let total = 0;
    this.forEachBetween(from, to, run, (journey) => {
      const route = this.#route(journey, run);
      if (!route) return;
      for (let row = route.low; row < route.high; row++) {
        total +=
          this.#metres(route.shard, row) * (partDone(route, row, to) - partDone(route, row, from));
      }
    });
    return total;
  }

  /** One direction of a road at a moment, and in the window that ends there. */
  use(edge: number, now: number, window: number, run: RunName): EdgeUse {
    const from = now - window;
    const use: EdgeUse = { now: 0, waiting: 0, entries: 0, metres: 0, delay: 0 };
    this.forEachBetween(from, now, run, (journey) => {
      const route = this.#route(journey, run);
      if (!route) return;
      const { shard } = route;
      const { enter, exit } = route.run;
      for (let row = route.low; row < route.high; row++) {
        if (shard.edge[row] !== edge) continue;
        if (enter[row]! > from && enter[row]! <= now) use.entries++;
        use.metres +=
          this.#metres(shard, row) * (partDone(route, row, now) - partDone(route, row, from));
        const ready = enter[row]! + shard.moving[row]! + shard.lost[row]!;
        use.delay += Math.max(0, Math.min(now, exit[row]!) - Math.max(from, ready));
        if (enter[row]! <= now && now < exit[row]!) {
          use.now++;
          if (now >= enter[row]! + shard.moving[row]!) use.waiting++;
        }
      }
    });
    return use;
  }

  /** Cars in the queue at the end of each of some edges. */
  queues(edges: readonly number[], now: number): Map<number, number[]> {
    const found = new Map<number, number[]>(edges.map((edge) => [edge, []]));
    this.forEachBetween(now, now, "limited", (journey) => {
      const route = this.#route(journey, "limited");
      if (!route) return;
      const row = this.#rowAt(route, now);
      if (stateAt(route, row, now) === "queue") found.get(route.shard.edge[row]!)?.push(journey);
    });
    return found;
  }

  /** Journeys that leave next, all in the same minute. The first of the day after the last one. */
  nextDepartures(now: number): number[] {
    const count = this.#order.length;
    const row = this.#after(now);
    const begin = row < count ? row : 0;
    let end = begin;
    while (end < count && this.#departures[end] === this.#departures[begin]) end++;
    return Array.from(this.#order.subarray(begin, end));
  }

  /** First row in the order of departures that leaves later than a moment. */
  #after(moment: number): number {
    if (this.#departures.length === 0 || this.#departures[0]! > moment) return 0;
    return lastReached(this.#departures, 0, this.#departures.length - 1, moment) + 1;
  }

  #route(journey: number, run: RunName): Route | null {
    const shard = this.#shards[this.#shardOf[journey] ?? -1];
    if (!shard) return null;
    const route = this.#routeOf[journey]!;
    return { shard, run: shard[run], low: shard.first[route]!, high: shard.first[route + 1]! };
  }

  #rowAt({ run, low, high }: Route, now: number): number {
    return lastReached(run.enter, low, high - 1, now);
  }

  #metres({ edge, begin, end }: RouteShard, row: number): number {
    const metres = this.roads.segments.metres[edge[row]! >> 1]!;
    return (metres * (end[row]! - begin[row]!)) / SHARE;
  }

  /** The point of a row at a moment. A waiting car stands at the end of its edge. */
  #locate(route: Route, row: number, now: number, target: Place): void {
    const { shard } = route;
    const edge = shard.edge[row]!;
    const share =
      (shard.begin[row]! + (shard.end[row]! - shard.begin[row]!) * partDone(route, row, now)) /
      SHARE;
    const known = this.#along(edge, share, target);
    if (known) return;
    // A piece of a few centimetres has no direction. The next longer one of the route has.
    const { x, y } = target;
    for (let step = 1; step < route.high - route.low; step++) {
      for (const other of [row + step, row - step]) {
        if (other < route.low || other >= route.high) continue;
        if (this.#along(shard.edge[other]!, other > row ? 0 : 1, target)) {
          target.x = x;
          target.y = y;
          return;
        }
      }
    }
  }

  /** Point at a share of a directed edge. Returns whether its direction is known. */
  #along(edge: number, share: number, target: Place): boolean {
    const { first, x, y, along } = this.roads.segments.shapes;
    const against = (edge & 1) === 1;
    const start = first[edge >> 1]!;
    const end = first[(edge >> 1) + 1]! - 1;
    const distance = along[end]! * (against ? 1 - share : share);
    let row = Math.min(lastReached(along, start, end, distance), end - 1);
    while (row > start && along[row + 1] === along[row]) row--;
    const dx = x[row + 1]! - x[row]!;
    const dy = y[row + 1]! - y[row]!;
    const length = along[row + 1]! - along[row]!;
    const part = length > 0 ? Math.min(1, (distance - along[row]!) / length) : 0;
    target.x = x[row]! + dx * part;
    target.y = y[row]! + dy * part;
    if (length === 0) return false;
    target.heading = against ? Math.atan2(-dx, dy) : Math.atan2(dx, -dy);
    return true;
  }
}

/** Share of the movement on a row that is done at a moment. */
function partDone({ shard, run }: Route, row: number, now: number): number {
  const since = now - run.enter[row]!;
  const moving = shard.moving[row]!;
  // A piece too short for a millisecond is done at once.
  if (since < 0) return 0;
  return since >= moving ? 1 : since / moving;
}

function stateAt({ shard, run }: Route, row: number, now: number): CarState {
  const reached = run.enter[row]! + shard.moving[row]!;
  if (now < reached) return "moving";
  return now < reached + shard.lost[row]! ? "junction" : "queue";
}

/** Cars on the road through the day, one count per minute. */
export function course({ journeys }: RoadRecords, run: RunName): Uint32Array {
  const arrival = run === "free" ? journeys.arrival : journeys.limitedArrival;
  const MINUTES = 1440;
  const change = new Int32Array(MINUTES + 1);
  for (let journey = 0; journey < journeys.count; journey++) {
    change[Math.ceil(journeys.departure[journey]! / 60_000)]!++;
    change[Math.min(MINUTES, Math.ceil(arrival[journey]! / 60_000))]!--;
  }
  const result = new Uint32Array(MINUTES);
  let running = 0;
  for (let minute = 0; minute < MINUTES; minute++) {
    running += change[minute]!;
    result[minute] = running;
  }
  return result;
}
