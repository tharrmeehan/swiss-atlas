/** One drive in full, for the car that is selected: every road of its route with the times of both runs. */
import { END, type CarHour } from "../data/cars";
import { SHARE, waitAt, type Delays, type Network } from "../data/network";
import { JUNCTION, MOVING, QUEUE, type CarState, type RunName } from "./fleet";

export type Times = {
  /** When the car enters every road, reaches its end, and may leave the queue there. */
  enter: Float64Array;
  reach: Float64Array;
  ready: Float64Array;
  arrival: number;
};

/** A plain object, so that it can be handed from one thread to the other. */
export type Drive = {
  person: number;
  trip: number;
  start: number;
  edges: Uint32Array;
  /** Metres from the start to the beginning of every road, and to the end of the last one. */
  metres: Float64Array;
  free: Times;
  jams: Times;
  /** The whole route as points relative to `ORIGIN`, with the metres from the start. */
  x: Float32Array;
  y: Float32Array;
  along: Float64Array;
  /** Roads of the same name in a row. */
  steps: { name: string; metres: number }[];
};

export type Position = {
  state: CarState;
  metres: number;
  /** Milliseconds spent in queues so far. */
  waited: number;
  x: number;
  y: number;
  heading: number;
};

export function describeDrive(
  network: Network,
  delays: Delays,
  cars: CarHour,
  row: number,
  nameOf: (segment: number) => string,
): Drive {
  const edges: number[] = [cars.firstEdge[row]!];
  const lost: number[] = [];
  const follow = (way: number) => {
    const at = network.turnFirst[edges.at(-1)!]! + way;
    lost.push(network.turnLost[at]!);
    edges.push(network.turnEdge[at]!);
  };
  for (let pair = cars.first[row]!; ; pair += 2) {
    for (let count = cars.turns[pair]!; count > 0; count--) follow(0);
    if (cars.turns[pair + 1] === END) break;
    follow(cars.turns[pair + 1]!);
  }
  const last = edges.length - 1;
  const begin = (index: number) => (index === 0 ? cars.begin[row]! : 0);
  const end = (index: number) => (index === last ? cars.end[row]! : SHARE);
  const start = cars.start[row]!;

  const timesOf = (waits: Delays | null): Times => {
    const times: Times = {
      enter: new Float64Array(edges.length),
      reach: new Float64Array(edges.length),
      ready: new Float64Array(edges.length),
      arrival: 0,
    };
    let clock = start;
    edges.forEach((edge, index) => {
      const whole = network.time[edge]!;
      times.enter[index] = clock;
      clock +=
        Math.floor((whole * end(index)) / SHARE) - Math.floor((whole * begin(index)) / SHARE);
      times.reach[index] = clock;
      if (index < last && waits) clock += waitAt(waits, edge, clock);
      times.ready[index] = clock;
      clock += lost[index] ?? 0;
    });
    times.arrival = clock;
    return times;
  };

  const metres = new Float64Array(edges.length + 1);
  const steps: Drive["steps"] = [];
  const [x, y, along]: [number[], number[], number[]] = [[], [], []];
  edges.forEach((edge, index) => {
    const length = network.decimetres[edge >> 1]! / 10;
    const driven = (length * (end(index) - begin(index))) / SHARE;
    metres[index + 1] = metres[index]! + driven;
    const name = nameOf(edge >> 1);
    const before = steps.at(-1);
    if (before?.name === name) before.metres += driven;
    else steps.push({ name, metres: driven });
    addPoints(network, edge, begin(index) / SHARE, end(index) / SHARE, (px, py, share) => {
      x.push(px);
      y.push(py);
      along.push(metres[index]! + length * share - (length * begin(index)) / SHARE);
    });
  });
  return {
    person: cars.person[row]!,
    trip: cars.trip[row]!,
    start,
    edges: Uint32Array.from(edges),
    metres,
    free: timesOf(null),
    jams: timesOf(delays),
    x: Float32Array.from(x),
    y: Float32Array.from(y),
    along: Float64Array.from(along),
    steps,
  };
}

/** Points of a directed edge between two shares of it, both ends included. */
function addPoints(
  { first, x, y, along }: Network,
  edge: number,
  from: number,
  to: number,
  add: (x: number, y: number, share: number) => void,
): void {
  const start = first[edge >> 1]!;
  const end = first[(edge >> 1) + 1]! - 1;
  const total = along[end]!;
  const against = (edge & 1) === 1;
  const at = (index: number) => (against ? end - index : start + index);
  const share = (index: number) =>
    total === 0
      ? index / (end - start)
      : (against ? total - along[at(index)]! : along[at(index)]!) / total;
  for (let index = 0; index < end - start; index++) {
    const [low, high] = [share(index), share(index + 1)];
    if (high < from || low > to || high === low) continue;
    for (const place of [Math.max(low, from), Math.min(high, to)]) {
      const part = (place - low) / (high - low);
      const [a, b] = [at(index), at(index + 1)];
      add(x[a]! + (x[b]! - x[a]!) * part, y[a]! + (y[b]! - y[a]!) * part, place);
    }
  }
}

/** Where the car is. Before and after the drive it stands at its ends. */
export function locate(drive: Drive, now: number, run: RunName): Position {
  const times = drive[run];
  const clock = Math.max(drive.start, Math.min(now, times.arrival));
  const last = drive.edges.length - 1;
  let index = lastAt(times.enter, clock);
  if (clock >= times.arrival) index = last;
  const enter = times.enter[index]!;
  const moving = times.reach[index]! - enter;
  const done = moving > 0 ? Math.min(1, (clock - enter) / moving) : 1;
  const metres = drive.metres[index]! + (drive.metres[index + 1]! - drive.metres[index]!) * done;
  let waited = 0;
  for (let row = 0; row <= index; row++) {
    waited += Math.max(0, Math.min(clock, times.ready[row]!) - times.reach[row]!);
  }
  const state: CarState =
    clock < times.reach[index]! || index === last
      ? MOVING
      : clock < times.ready[index]!
        ? QUEUE
        : JUNCTION;
  return { state, metres, waited, ...placeAt(drive, metres) };
}

/** The point after some metres, and the direction of travel there, clockwise from north. */
export function placeAt(
  { x, y, along }: Drive,
  metres: number,
): { x: number; y: number; heading: number } {
  const last = along.length - 1;
  let row = Math.min(Math.max(0, last - 1), lastAt(along, metres));
  // A piece without length has no direction.
  while (row > 0 && x[row] === x[row + 1] && y[row] === y[row + 1]) row--;
  const next = Math.min(last, row + 1);
  const length = along[next]! - along[row]!;
  const part = length > 0 ? Math.min(1, Math.max(0, (metres - along[row]!) / length)) : 0;
  const [dx, dy] = [x[next]! - x[row]!, y[next]! - y[row]!];
  return { x: x[row]! + dx * part, y: y[row]! + dy * part, heading: Math.atan2(dx, -dy) };
}

/** Last row whose value is not larger, for ascending values. */
function lastAt(values: Float64Array, value: number): number {
  let [low, high] = [0, values.length - 1];
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (values[middle]! <= value) low = middle;
    else high = middle - 1;
  }
  return low;
}
