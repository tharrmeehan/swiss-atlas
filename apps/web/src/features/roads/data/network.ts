/**
 * Roads of the simulated cars. The writer is `pipelines/geo/src/atlas_geo/roads/export.py`.
 *
 * A *segment* is a piece of road between two junctions. A *directed edge* is twice its number, plus
 * one against its drawing. The first `used` segments carry cars and have a shape.
 */
import { z } from "zod";
import { readContainer } from "../../../domain/container";
import { DataError } from "../../../domain/load";
import { mercator, ORIGIN } from "../../mobility/data/timetable";

type Ints = ArrayLike<number>;

export const roadHeaderSchema = z.object({
  schemaVersion: z.literal("2.0"),
  buildId: z.string(),
  populationBuildId: z.string(),
});
const networkHeaderSchema = roadHeaderSchema.extend({ texts: z.array(z.string()) });
const delayHeaderSchema = roadHeaderSchema.extend({
  binMs: z.number().int().positive(),
  bins: z.number().int().positive(),
  unitMs: z.number().int().positive(),
});

/** Positions on an edge are thousandths of its length, in the direction of travel. */
export const SHARE = 1000;
const DEGREE = 1_000_000;

export type Network = {
  readonly buildId: string;
  readonly segments: number;
  readonly used: number;
  readonly texts: readonly string[];
  readonly way: Ints;
  readonly firstNode: Ints;
  readonly lastNode: Ints;
  readonly kind: Ints;
  /** Position in `texts` plus one, or 0. */
  readonly name: Ints;
  readonly ref: Ints;
  /** 1 tunnel, 2 bridge. */
  readonly flags: Ints;
  readonly decimetres: Ints;
  /** By directed edge. 0 means closed, no mapped limit, and no capacity. */
  readonly time: Uint32Array;
  readonly limit: Uint8Array;
  readonly capacity: Uint16Array;
  /** Points of segment s are rows first[s] to first[s + 1], in Web Mercator relative to `ORIGIN`. */
  readonly first: Uint32Array;
  readonly x: Float32Array;
  readonly y: Float32Array;
  /** Length from the first point of the segment, in the same units. */
  readonly along: Float32Array;
  /** What follows edge e are rows turnFirst[e] to turnFirst[e + 1], the most usual one first. */
  readonly turnFirst: Uint32Array;
  readonly turnEdge: Uint32Array;
  readonly turnLost: Ints;
};

/** Average wait at the end of an edge, by time of day. */
export type Delays = {
  /** Row of an edge, or -1 where nobody ever waits. */
  readonly row: Int32Array;
  readonly wait: Ints;
  readonly bins: number;
  readonly binMs: number;
  readonly unitMs: number;
};

export function parseNetwork(buffer: ArrayBuffer): Network {
  const { header, column } = readContainer(buffer, networkHeaderSchema);
  const way = column("segmentWay");
  const segments = way.length;
  const lon = column("lineLon");
  const lat = column("lineLat");
  const steps = column("lineSteps");
  const used = steps.length;
  const both = <T extends Uint8Array | Uint16Array | Uint32Array>(name: string, target: T): T => {
    const [forward, backward] = [column(`${name}Forward`), column(`${name}Backward`)];
    if (forward.length !== segments || backward.length !== segments) {
      throw new DataError("the road network has tables that do not fit together");
    }
    for (let row = 0; row < segments; row++) {
      target[row * 2] = forward[row]!;
      target[row * 2 + 1] = backward[row]!;
    }
    return target;
  };
  const table = (name: string) => {
    const values = column(name);
    if (values.length !== segments) {
      throw new DataError("the road network has tables that do not fit together");
    }
    return values;
  };

  const first = new Uint32Array(used + 1);
  for (let row = 0; row < used; row++) first[row + 1] = first[row]! + steps[row]! + 1;
  const points = first[used]!;
  const stepLon = column("stepLon");
  const stepLat = column("stepLat");
  const turnCount = column("turnCount");
  const turnStep = column("turnStep");
  const turnLost = column("turnLost");
  const turnFirst = new Uint32Array(turnCount.length + 1);
  for (let row = 0; row < turnCount.length; row++) {
    turnFirst[row + 1] = turnFirst[row]! + turnCount[row]!;
  }
  if (
    lon.length !== used ||
    lat.length !== used ||
    used > segments ||
    stepLon.length !== points - used ||
    stepLat.length !== stepLon.length ||
    turnCount.length !== used * 2 ||
    turnFirst.at(-1) !== turnStep.length ||
    turnLost.length !== turnStep.length
  ) {
    throw new DataError("the road network has tables that do not fit together");
  }
  const x = new Float32Array(points);
  const y = new Float32Array(points);
  const along = new Float32Array(points);
  for (let segment = 0, row = 0, step = 0; segment < used; segment++) {
    let east = lon[segment]!;
    let north = lat[segment]!;
    let [beforeX, beforeY, length] = [0, 0, 0];
    for (let index = 0; index <= steps[segment]!; index++, row++) {
      if (index > 0) {
        east += stepLon[step]!;
        north += stepLat[step]!;
        step++;
      }
      const point = mercator(east / DEGREE, north / DEGREE);
      const [px, py] = [point.x - ORIGIN.x, point.y - ORIGIN.y];
      if (index > 0) length += Math.hypot(px - beforeX, py - beforeY);
      x[row] = px;
      y[row] = py;
      along[row] = length;
      [beforeX, beforeY] = [px, py];
    }
  }
  const turnEdge = new Uint32Array(turnStep.length);
  for (let edge = 0; edge < turnCount.length; edge++) {
    for (let row = turnFirst[edge]!; row < turnFirst[edge + 1]!; row++) {
      const other = edge + turnStep[row]!;
      if (other < 0 || other >= used * 2) throw new DataError("a road leads nowhere");
      turnEdge[row] = other;
    }
  }
  return {
    buildId: header.buildId,
    segments,
    used,
    texts: header.texts,
    way,
    firstNode: table("segmentFirst"),
    lastNode: table("segmentLast"),
    kind: table("segmentKind"),
    name: table("segmentName"),
    ref: table("segmentRef"),
    flags: table("segmentFlags"),
    decimetres: table("segmentDecimetres"),
    time: both("time", new Uint32Array(segments * 2)),
    limit: both("limit", new Uint8Array(segments * 2)),
    capacity: both("capacity", new Uint16Array(segments * 2)),
    first,
    x,
    y,
    along,
    turnFirst,
    turnEdge,
    turnLost,
  };
}

export function parseDelays(buffer: ArrayBuffer, network: Network): Delays {
  const { header, column } = readContainer(buffer, delayHeaderSchema);
  sameBuild(header.buildId, network, "the waits");
  const edge = column("edge");
  const wait = column("wait");
  if (wait.length !== edge.length * header.bins) {
    throw new DataError("the waits have tables that do not fit together");
  }
  const row = new Int32Array(network.used * 2).fill(-1);
  for (let index = 0; index < edge.length; index++) row[edge[index]!] = index;
  return { row, wait, bins: header.bins, binMs: header.binMs, unitMs: header.unitMs };
}

/** Cars that enter each directed edge in one hour. 0 where the file names none. */
export function parseUse(buffer: ArrayBuffer, network: Network, hour: number): Uint16Array {
  const { header, column } = readContainer(
    buffer,
    roadHeaderSchema.extend({ hour: z.number().int() }),
  );
  sameBuild(header.buildId, network, "the use of roads");
  if (header.hour !== hour) throw new DataError("the use of roads belongs to another hour");
  const edge = column("edge");
  const cars = column("cars");
  if (edge.length !== cars.length) {
    throw new DataError("the use of roads has tables that do not fit together");
  }
  const result = new Uint16Array(network.used * 2);
  for (let index = 0; index < edge.length; index++) result[edge[index]!] = cars[index]!;
  return result;
}

export function sameBuild(buildId: string, network: Network, what: string): void {
  if (buildId !== network.buildId) {
    throw new DataError(`${what} belong to another build of the cars`);
  }
}

/** Milliseconds a car waits when it reaches the end of an edge, as the pipeline calculates it. */
export function waitAt(delays: Delays, edge: number, time: number): number {
  const row = delays.row[edge]!;
  if (row < 0) return 0;
  const { bins, binMs, unitMs, wait } = delays;
  const base = row * bins;
  const shifted = time - Math.floor(binMs / 2);
  if (shifted <= 0) return wait[base]! * unitMs;
  const index = Math.floor(shifted / binMs);
  if (index >= bins - 1) return wait[base + bins - 1]! * unitMs;
  const low = wait[base + index]! * unitMs;
  const high = wait[base + index + 1]! * unitMs;
  return low === high ? low : low + Math.floor(((high - low) * (shifted - index * binMs)) / binMs);
}
