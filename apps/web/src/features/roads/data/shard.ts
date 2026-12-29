/** The routes driven in one part of the day. A journey that crosses the edge is in both files. */
import { z } from "zod";
import { readContainer } from "../../../domain/container";
import type { RoadShardInfo } from "../../../domain/contracts";
import { DataError } from "../../../domain/load";
import { positions } from "../../mobility/data/timetable";
import { SHARE, type RoadRecords } from "./roads";

export const shardHeaderSchema = z.object({
  schemaVersion: z.literal("1.0"),
  buildId: z.string(),
  populationBuildId: z.string(),
  startMinute: z.number().int(),
  endMinute: z.number().int(),
});

/** Times of one run, by row. All in milliseconds since midnight. */
export type Run = {
  /** When the car enters the edge. */
  readonly enter: Uint32Array;
  /** When it leaves it, after whatever it has waited at its end. */
  readonly exit: Uint32Array;
};

export type RouteShard = {
  readonly count: number;
  /** Numbers of the journeys, ascending. */
  readonly journey: ArrayLike<number>;
  /** Edges of route r are rows first[r] to first[r + 1]. */
  readonly first: Uint32Array;
  readonly edge: ArrayLike<number>;
  /** Where the car joins and leaves the edge, in thousandths in the direction of travel. */
  readonly begin: Uint16Array;
  readonly end: Uint16Array;
  /** Milliseconds of movement. What is left until the exit is waiting. */
  readonly moving: Uint32Array;
  /** Waiting at a junction or signal at the end of the edge, the same in both runs. */
  readonly lost: ArrayLike<number>;
  readonly free: Run;
  readonly limited: Run;
};

export function parseShard(
  buffer: ArrayBuffer,
  roads: RoadRecords,
  info: RoadShardInfo,
): RouteShard {
  const { header, column } = readContainer(buffer, shardHeaderSchema);
  if (header.buildId !== roads.buildId) {
    throw new DataError(`${info.path} belongs to another build of the drives`);
  }
  if (header.startMinute !== info.startMinute || header.endMinute !== info.endMinute) {
    throw new DataError(`${info.path} covers other hours than its manifest says`);
  }
  const journey = column("journey");
  const first = positions(column("routeEdges"));
  const joined = column("routeBegin");
  const left = column("routeEnd");
  const edge = column("edge");
  const lost = column("edgeLost");
  if (
    journey.length !== info.journeys ||
    first.length !== journey.length + 1 ||
    joined.length !== journey.length ||
    left.length !== journey.length ||
    first.at(-1) !== edge.length ||
    lost.length !== edge.length
  ) {
    throw new DataError(`${info.path} has tables that do not fit together`);
  }
  const begin = new Uint16Array(edge.length);
  const end = new Uint16Array(edge.length).fill(SHARE);
  const moving = new Uint32Array(edge.length);
  const free: Run = { enter: new Uint32Array(edge.length), exit: new Uint32Array(edge.length) };
  // Most journeys never wait, so the second run mostly repeats the first one.
  const limited: Run =
    roads.waits.size === 0
      ? free
      : { enter: new Uint32Array(edge.length), exit: new Uint32Array(edge.length) };
  const { journeys, edges, segments, waits } = roads;
  for (let route = 0; route < journey.length; route++) {
    const number = journey[route]!;
    const low = first[route]!;
    const high = first[route + 1]!;
    if (number >= journeys.count || low === high) {
      throw new DataError(`${info.path} has a route without a journey`);
    }
    begin[low] = joined[route]!;
    end[high - 1] = left[route]!;
    const own = waits.get(number);
    let clock = journeys.departure[number]!;
    let extra = 0;
    for (let row = low; row < high; row++) {
      const whole = edges.time[edge[row]!];
      if (!whole || edge[row]! >> 1 >= segments.shapes.count) {
        throw new DataError(`${info.path} uses a road that is closed or unknown`);
      }
      // The same whole numbers as in the pipeline, so that both end in the same millisecond.
      moving[row] =
        Math.floor((whole * end[row]!) / SHARE) - Math.floor((whole * begin[row]!) / SHARE);
      free.enter[row] = clock;
      clock += moving[row]! + lost[row]!;
      free.exit[row] = clock;
      if (limited === free) continue;
      limited.enter[row] = free.enter[row]! + extra;
      extra += own?.get(row - low) ?? 0;
      limited.exit[row] = clock + extra;
    }
    if (clock !== journeys.arrival[number]) {
      throw new DataError(`${info.path} has a route that ends at another time than its journey`);
    }
  }
  return { count: journey.length, journey, first, edge, begin, end, moving, lost, free, limited };
}
