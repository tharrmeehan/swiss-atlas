/**
 * All cars of one hour, moved together.
 *
 * Where a car is depends on the moment and the run only. The fleet keeps the place of every car on
 * its route, because going on from there is much quicker than starting again. Going back in time
 * starts again. Both ways lead to the same state.
 *
 * Rules at the edges: a drive runs from its start up to, but not including, its arrival. At the end of
 * an edge a car first waits in the queue, then for the junction.
 */
import { END, type CarHour } from "../data/cars";
import { SHARE, waitAt, type Delays, type Network } from "../data/network";

/** `jams`: cars wait where others are in the way. `free`: the same starts and routes without that. */
export type RunName = "jams" | "free";

export const MOVING = 0;
export const JUNCTION = 1;
export const QUEUE = 2;
export type CarState = typeof MOVING | typeof JUNCTION | typeof QUEUE;

/** West, south, east and north, in Web Mercator relative to `ORIGIN`. North is the smaller y. */
export type Box = { left: number; top: number; right: number; bottom: number };

/** Positions at two moments, for whoever draws what lies between them. */
export type Frame = {
  from: number;
  to: number;
  count: number;
  /** x and y at the first moment, then at the second one. */
  places: Float32Array;
  state: Uint8Array;
  person: Uint32Array;
  trip: Uint8Array;
  /** Cars of the whole country at the first moment, and how many of them stand in a queue. */
  driving: number;
  waiting: number;
};

export class Fleet {
  readonly #network: Network;
  readonly #delays: Delays | null;
  readonly cars: CarHour;
  readonly run: RunName;
  readonly #arrival: Uint32Array;
  /** Drives by start. */
  readonly #order: Uint32Array;
  #started = 0;
  readonly #active: Uint32Array;
  #count = 0;
  #clock = -1;

  // Where each drive is: pair in the turns, usual turns left in it, and the times of its edge.
  readonly #pair: Uint32Array;
  readonly #left: Uint8Array;
  readonly #edge: Uint32Array;
  readonly #enter: Uint32Array;
  readonly #reach: Uint32Array;
  readonly #ready: Uint32Array;
  readonly #leave: Uint32Array;
  /** 1 on the first edge, 2 on the last one. */
  readonly #ends: Uint8Array;
  /** Position at the last moment asked for. */
  readonly #x: Float32Array;
  readonly #y: Float32Array;
  readonly #point = { x: 0, y: 0 };

  constructor(network: Network, delays: Delays, cars: CarHour, run: RunName) {
    this.#network = network;
    this.#delays = run === "jams" ? delays : null;
    this.cars = cars;
    this.run = run;
    const { count } = cars;
    this.#pair = new Uint32Array(count);
    this.#left = new Uint8Array(count);
    this.#edge = new Uint32Array(count);
    this.#enter = new Uint32Array(count);
    this.#reach = new Uint32Array(count);
    this.#ready = new Uint32Array(count);
    this.#leave = new Uint32Array(count);
    this.#ends = new Uint8Array(count);
    this.#x = new Float32Array(count);
    this.#y = new Float32Array(count);
    this.#active = new Uint32Array(count);
    this.#arrival = new Uint32Array(count);
    for (let car = 0; car < count; car++) {
      this.#begin(car);
      while ((this.#ends[car]! & 2) === 0) this.#step(car);
      this.#arrival[car] = this.#reach[car]!;
    }
    this.#order = byStart(cars.start);
  }

  arrival(car: number): number {
    return this.#arrival[car]!;
  }

  /** Move all cars to a moment. */
  seek(now: number): void {
    const { start } = this.cars;
    if (now < this.#clock || this.#clock < 0) {
      this.#count = 0;
      this.#started = 0;
    }
    this.#clock = now;
    let kept = 0;
    for (let row = 0; row < this.#count; row++) {
      const car = this.#active[row]!;
      if (this.#arrival[car]! <= now) continue;
      while (this.#leave[car]! <= now) this.#step(car);
      this.#active[kept++] = car;
    }
    const { count } = this.cars;
    for (; this.#started < count; this.#started++) {
      const car = this.#order[this.#started]!;
      if (start[car]! > now) break;
      if (this.#arrival[car]! <= now) continue;
      this.#begin(car);
      while (this.#leave[car]! <= now) this.#step(car);
      this.#active[kept++] = car;
    }
    this.#count = kept;
  }

  /**
   * Every car in a box from one moment to another. Whoever arrives in between is left out, and
   * whoever starts in between appears at the next frame. Afterwards the fleet stands at the second moment.
   */
  frame(from: number, to: number, box: Box): Frame {
    if (this.#clock !== from) this.seek(from);
    const driving = this.#count;
    let waiting = 0;
    let shown = 0;
    for (let row = 0; row < driving; row++) {
      const car = this.#active[row]!;
      if (this.#stateAt(car, from) === QUEUE) waiting++;
      this.#place(car, from);
      this.#x[car] = this.#point.x;
      this.#y[car] = this.#point.y;
      if (inside(this.#point.x, this.#point.y, box)) shown++;
    }
    const places = new Float32Array(shown * 4);
    const state = new Uint8Array(shown);
    const person = new Uint32Array(shown);
    const trip = new Uint8Array(shown);
    const chosen = new Uint32Array(shown);
    let count = 0;
    for (let row = 0; row < driving; row++) {
      const car = this.#active[row]!;
      if (inside(this.#x[car]!, this.#y[car]!, box)) chosen[count++] = car;
    }
    count = 0;
    if (to > from) this.seek(to);
    for (const car of chosen) {
      if (this.#arrival[car]! <= to) continue;
      this.#place(car, to);
      places[count * 4] = this.#x[car]!;
      places[count * 4 + 1] = this.#y[car]!;
      places[count * 4 + 2] = this.#point.x;
      places[count * 4 + 3] = this.#point.y;
      state[count] = this.#stateAt(car, to);
      person[count] = this.cars.person[car]!;
      trip[count] = this.cars.trip[car]!;
      count++;
    }
    return { from, to, count, places, state, person, trip, driving, waiting };
  }

  /** Row of a drive, or -1. */
  find(person: number, trip: number): number {
    const { cars } = this;
    let [low, high] = [0, cars.count];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (cars.person[middle]! < person) low = middle + 1;
      else high = middle;
    }
    for (; low < cars.count && cars.person[low] === person; low++) {
      if (cars.trip[low] === trip) return low;
    }
    return -1;
  }

  /**
   * One of the cars on the road at a moment, in a box if there are any. The turns go through them in a
   * fixed, mixed order, so a choice can be repeated and favours nobody.
   */
  pick(now: number, turn: number, box: Box | null): { person: number; trip: number } | null {
    this.seek(now);
    const pool: number[] = [];
    for (let row = 0; row < this.#count; row++) {
      const car = this.#active[row]!;
      // Who is about to arrive is poor company.
      if (this.#arrival[car]! < now + SOON_MS) continue;
      if (box) {
        this.#place(car, now);
        if (!inside(this.#point.x, this.#point.y, box)) continue;
      }
      pool.push(car);
    }
    if (pool.length === 0) return box ? this.pick(now, turn, null) : null;
    const car = pool[(turn * STRIDE) % pool.length]!;
    return { person: this.cars.person[car]!, trip: this.cars.trip[car]! };
  }

  #stateAt(car: number, now: number): CarState {
    if (now < this.#reach[car]!) return MOVING;
    return now < this.#ready[car]! ? QUEUE : JUNCTION;
  }

  #begin(car: number): void {
    const { cars } = this;
    const pair = cars.first[car]!;
    this.#pair[car] = pair;
    this.#left[car] = cars.turns[pair]!;
    this.#edge[car] = cars.firstEdge[car]!;
    this.#ends[car] = 1 | (cars.turns[pair] === 0 && cars.turns[pair + 1] === END ? 2 : 0);
    this.#time(car, cars.start[car]!);
  }

  /** Go on to the next edge of the route. */
  #step(car: number): void {
    const { turns } = this.cars;
    const { turnFirst, turnEdge } = this.#network;
    const pair = this.#pair[car]!;
    let way = 0;
    if (this.#left[car]! > 0) this.#left[car]!--;
    else {
      way = turns[pair + 1]!;
      this.#pair[car] = pair + 2;
      this.#left[car] = turns[pair + 2]!;
    }
    this.#edge[car] = turnEdge[turnFirst[this.#edge[car]!]! + way]!;
    const next = this.#pair[car]!;
    this.#ends[car] = this.#left[car] === 0 && turns[next + 1] === END ? 2 : 0;
    this.#time(car, this.#leave[car]!);
  }

  /** Times of the edge the car is on, from when it enters it. */
  #time(car: number, enter: number): void {
    const { time, turnFirst, turnLost } = this.#network;
    const edge = this.#edge[car]!;
    const whole = time[edge]!;
    const ends = this.#ends[car]!;
    const low = ends & 1 ? this.cars.begin[car]! : 0;
    const high = ends & 2 ? this.cars.end[car]! : SHARE;
    const reach = enter + Math.floor((whole * high) / SHARE) - Math.floor((whole * low) / SHARE);
    this.#enter[car] = enter;
    this.#reach[car] = reach;
    if (ends & 2) {
      this.#ready[car] = this.#leave[car] = reach;
      return;
    }
    const ready = reach + (this.#delays ? waitAt(this.#delays, edge, reach) : 0);
    this.#ready[car] = ready;
    const way = this.#left[car]! > 0 ? 0 : this.cars.turns[this.#pair[car]! + 1]!;
    this.#leave[car] = ready + turnLost[turnFirst[edge]! + way]!;
  }

  #place(car: number, now: number): void {
    const ends = this.#ends[car]!;
    const enter = this.#enter[car]!;
    const moving = this.#reach[car]! - enter;
    const done = now >= this.#reach[car]! || moving === 0 ? 1 : (now - enter) / moving;
    const low = ends & 1 ? this.cars.begin[car]! : 0;
    const high = ends & 2 ? this.cars.end[car]! : SHARE;
    pointOn(this.#network, this.#edge[car]!, (low + (high - low) * done) / SHARE, this.#point);
  }
}

/** Nobody wants to follow a car that arrives within half a minute. */
const SOON_MS = 30_000;
const STRIDE = 7919;

const inside = (x: number, y: number, box: Box): boolean =>
  x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;

/** The point at a share of a directed edge. */
export function pointOn(
  { first, x, y, along }: Network,
  edge: number,
  share: number,
  target: { x: number; y: number },
): void {
  const segment = edge >> 1;
  const start = first[segment]!;
  const end = first[segment + 1]! - 1;
  const distance = along[end]! * (edge & 1 ? 1 - share : share);
  let row = start;
  while (row < end - 1 && along[row + 1]! < distance) row++;
  const length = along[row + 1]! - along[row]!;
  const part = length > 0 ? Math.min(1, Math.max(0, (distance - along[row]!) / length)) : 0;
  target.x = x[row]! + (x[row + 1]! - x[row]!) * part;
  target.y = y[row]! + (y[row + 1]! - y[row]!) * part;
}

/** Rows by start. Starts are whole seconds of a day, so counting them is enough. */
function byStart(start: Uint32Array): Uint32Array {
  const first = new Uint32Array(2 * 86_400 + 1);
  const second = (row: number) => Math.min(2 * 86_400 - 1, start[row]! / 1000);
  for (let row = 0; row < start.length; row++) first[second(row) + 1]!++;
  for (let index = 1; index < first.length; index++) first[index]! += first[index - 1]!;
  const order = new Uint32Array(start.length);
  for (let row = 0; row < start.length; row++) order[first[second(row)]!++] = row;
  return order;
}
