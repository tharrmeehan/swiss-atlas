/**
 * Holds the roads and the cars, and answers questions about them.
 *
 * It runs in a thread of its own, because moving a quarter of a million cars would otherwise hold up the
 * map. Everything that goes in and out is plain data. Tests call it directly.
 */
import { parseCars, type CarHour } from "../data/cars";
import { roadName } from "../data/names";
import {
  parseDelays,
  parseNetwork,
  parseUse,
  waitAt,
  type Delays,
  type Network,
} from "../data/network";
import { describeDrive, type Drive } from "./drive";
import { Fleet, type Box, type Frame, type RunName } from "./fleet";

export type RoadMeasure = "use" | "wait";

/** Lowest value of each class: cars per hour and direction, and seconds of waiting. */
export const BREAKS: Record<RoadMeasure, readonly [number, number, number, number]> = {
  use: [1, 100, 500, 1500],
  wait: [10, 60, 180, 600],
};

/** First zoom level of each kind of road in the tiles, in the order of `ROAD_KINDS`. */
const FIRST_ZOOM = [6, 8, 6, 7, 8, 9, 11, 11, 11];
/** Hours kept in memory. The shown one, its neighbours, and those of a selected car. */
const KEPT_HOURS = 4;

export type Painted = { segment: Uint32Array; forward: Uint8Array; backward: Uint8Array };

export type RoadFacts = {
  name: string;
  kind: number;
  metres: number;
  /** Milliseconds on a free road, for this direction and the other one. 0 if closed. */
  time: number;
  timeBack: number;
  limit: number;
  /** Cars per hour that can leave it. */
  capacity: number;
  tunnel: boolean;
  bridge: boolean;
  /** OpenStreetMap way, and the points it runs between. */
  key: string;
  heading: number | null;
  /** Cars that enter it in the hour asked for, or `null` while that is not loaded. */
  cars: number | null;
  /** Average wait at its end at the moment asked for, in ms. */
  wait: number;
};

export type HourFiles = { hour: number; cars: string; use: string };

type Hour = { cars: CarHour; use: Uint16Array; fleets: Partial<Record<RunName, Fleet>> };

export class FleetHost {
  readonly #fetch: (path: string) => Promise<ArrayBuffer>;
  #network: Network | null = null;
  #delays: Delays | null = null;
  readonly #hours = new Map<number, Hour>();

  constructor(fetcher: (path: string) => Promise<ArrayBuffer>) {
    this.#fetch = fetcher;
  }

  async open(paths: { network: string; delays: string }): Promise<{
    buildId: string;
    segments: number;
    used: number;
  }> {
    const [roads, waits] = await Promise.all([
      this.#fetch(paths.network),
      this.#fetch(paths.delays),
    ]);
    this.#network = parseNetwork(roads);
    this.#delays = parseDelays(waits, this.#network);
    const { buildId, segments, used } = this.#network;
    return { buildId, segments, used };
  }

  /** Load an hour, and forget the one that was used least recently if there are too many. */
  async load({ hour, cars, use }: HourFiles): Promise<{ count: number }> {
    const network = this.#ready();
    const [carFile, useFile] = await Promise.all([this.#fetch(cars), this.#fetch(use)]);
    const loaded: Hour = {
      cars: parseCars(carFile, network, hour),
      use: parseUse(useFile, network, hour),
      fleets: {},
    };
    this.#hours.set(hour, loaded);
    return { count: loaded.cars.count };
  }

  /** Forget every hour but these. */
  keep(hours: readonly number[]): Promise<number[]> {
    for (const hour of this.#hours.keys()) {
      if (this.#hours.size > KEPT_HOURS && !hours.includes(hour)) this.#hours.delete(hour);
    }
    return Promise.resolve([...this.#hours.keys()]);
  }

  frame(query: {
    hour: number;
    run: RunName;
    from: number;
    to: number;
    box: Box;
  }): Promise<Frame | null> {
    const fleet = this.#fleet(query.hour, query.run);
    return Promise.resolve(fleet && fleet.frame(query.from, query.to, query.box));
  }

  pick(query: {
    hour: number;
    run: RunName;
    now: number;
    turn: number;
    box: Box | null;
  }): Promise<{ person: number; trip: number } | null> {
    const fleet = this.#fleet(query.hour, query.run);
    return Promise.resolve(fleet && fleet.pick(query.now, query.turn, query.box));
  }

  drive(query: { hour: number; person: number; trip: number }): Promise<Drive | null> {
    const fleet = this.#fleet(query.hour, "jams");
    const row = fleet?.find(query.person, query.trip) ?? -1;
    if (!fleet || row < 0) return Promise.resolve(null);
    const network = this.#ready();
    return Promise.resolve(
      describeDrive(network, this.#delays!, fleet.cars, row, (segment) =>
        roadName(network, segment),
      ),
    );
  }

  /** Class of both directions for every road that the map draws in a box and that has one. */
  paint(query: {
    hour: number;
    measure: RoadMeasure;
    now: number;
    box: Box;
    zoom: number;
  }): Promise<Painted | null> {
    const network = this.#ready();
    const hour = this.#hours.get(query.hour);
    if (!hour) return Promise.resolve(null);
    const delays = this.#delays!;
    const { box, zoom, measure, now } = query;
    const breaks = BREAKS[measure];
    const value =
      measure === "use"
        ? (edge: number) => hour.use[edge]!
        : (edge: number) => (delays.row[edge]! < 0 ? 0 : waitAt(delays, edge, now) / 1000);
    const classOf = (amount: number) => {
      let level = 0;
      while (level < breaks.length && amount >= breaks[level]!) level++;
      return level;
    };
    const found: number[] = [];
    const levels: number[] = [];
    const { kind, first, x, y } = network;
    for (let segment = 0; segment < network.used; segment++) {
      if (FIRST_ZOOM[kind[segment]!]! > zoom) continue;
      const start = first[segment]!;
      const end = first[segment + 1]! - 1;
      // A piece of road is short. One that crosses a corner of the box without an end in it is rare.
      if (
        Math.max(x[start]!, x[end]!) < box.left ||
        Math.min(x[start]!, x[end]!) > box.right ||
        Math.max(y[start]!, y[end]!) < box.top ||
        Math.min(y[start]!, y[end]!) > box.bottom
      ) {
        continue;
      }
      const level = classOf(value(segment * 2)) * 8 + classOf(value(segment * 2 + 1));
      if (level === 0) continue;
      found.push(segment);
      levels.push(level);
    }
    return Promise.resolve({
      segment: Uint32Array.from(found),
      forward: Uint8Array.from(levels, (level) => level >> 3),
      backward: Uint8Array.from(levels, (level) => level & 7),
    });
  }

  road(query: { edge: number; hour: number | null; now: number }): Promise<RoadFacts | null> {
    const network = this.#ready();
    const { edge } = query;
    const segment = edge >> 1;
    if (segment >= network.segments) return Promise.resolve(null);
    const used = segment < network.used;
    const nodes = [network.firstNode[segment]!, network.lastNode[segment]!];
    if (edge & 1) nodes.reverse();
    const hour = query.hour === null ? undefined : this.#hours.get(query.hour);
    let heading: number | null = null;
    if (used) {
      const [start, end] = [network.first[segment]!, network.first[segment + 1]! - 1];
      const [a, b] = edge & 1 ? [end, start] : [start, end];
      const [dx, dy] = [network.x[b]! - network.x[a]!, network.y[b]! - network.y[a]!];
      if (dx !== 0 || dy !== 0) heading = Math.atan2(dx, -dy);
    }
    return Promise.resolve({
      name: roadName(network, segment),
      kind: network.kind[segment]!,
      metres: network.decimetres[segment]! / 10,
      time: network.time[edge]!,
      timeBack: network.time[edge ^ 1]!,
      limit: network.limit[edge]!,
      capacity: network.capacity[edge]!,
      tunnel: (network.flags[segment]! & 1) === 1,
      bridge: (network.flags[segment]! & 2) === 2,
      key: `${network.way[segment]!}/${nodes.join("-")}`,
      heading,
      cars: hour ? (used ? hour.use[edge]! : 0) : null,
      wait: used ? waitAt(this.#delays!, edge, query.now) : 0,
    });
  }

  #ready(): Network {
    if (!this.#network) throw new Error("the road network is not loaded");
    return this.#network;
  }

  #fleet(number: number, run: RunName): Fleet | null {
    const hour = this.#hours.get(number);
    if (!hour) return null;
    return (hour.fleets[run] ??= new Fleet(this.#ready(), this.#delays!, hour.cars, run));
  }
}

/** What crosses the border between the threads. */
export type HostMethod = "open" | "load" | "keep" | "frame" | "pick" | "drive" | "paint" | "road";
export type HostCall = { id: number; method: HostMethod; argument: unknown };
export type HostAnswer = { id: number; result?: unknown; error?: string };

/** Buffers of an answer, which are handed over instead of copied. */
export function buffersOf(result: unknown): ArrayBuffer[] {
  if (typeof result !== "object" || result === null) return [];
  return Object.values(result).flatMap((value: unknown) =>
    ArrayBuffer.isView(value) && value.buffer instanceof ArrayBuffer ? [value.buffer] : [],
  );
}
