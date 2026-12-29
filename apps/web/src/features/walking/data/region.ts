/**
 * The walks of one commune. The writer is `pipelines/geo/src/atlas_geo/walking/export.py`.
 *
 * A walk is a trip of the population. Who makes it and when is read from there, never from here.
 */
import { z } from "zod";
import { readContainer } from "../../../domain/container";
import { WALK_STATUSES } from "../../../domain/contracts";
import { DataError } from "../../../domain/load";
import { lineShapes, positions, type Legs } from "../../mobility/data/timetable";
import type { PopulationRecords } from "../../population/data/records";

export const regionHeaderSchema = z.object({
  schemaVersion: z.literal("1.0"),
  populationBuildId: z.string(),
  networkVersion: z.string(),
  commune: z.number().int(),
});

const DEGREE = 1_000_000;
const WALKED = WALK_STATUSES.indexOf("walked");

type Ints = ArrayLike<number>;

export type WalkRegion = {
  readonly commune: number;
  /** Every trip inside the commune, by its number in the population, in ascending order. */
  readonly trips: {
    readonly count: number;
    readonly row: Ints;
    /** Position in `WALK_STATUSES`. */
    readonly status: Ints;
    /** Row of the walk, or -1. */
    readonly walk: Int32Array;
  };
  readonly walks: {
    readonly count: number;
    /** Number of the trip in the population. */
    readonly trip: Uint32Array;
    readonly way: Uint32Array;
    /** 1 when the way is walked from its end to its start. */
    readonly backwards: Uint8Array;
  };
  readonly ways: {
    readonly count: number;
    readonly metres: Float64Array;
    /** Lines of way w are rows first[w] to first[w + 1]. */
    readonly first: Uint32Array;
    readonly line: Uint32Array;
    /** The joined line of each way, from its start to its end. */
    readonly shapes: Legs;
  };
  readonly lines: {
    /** Position in the kinds of the manifest. */
    readonly kind: Ints;
    /** Length in the units of the shapes. Only good for comparing. */
    readonly length: (line: number) => number;
    /** Identifier in swissTLM3D. */
    readonly id: (line: number) => string;
  };
};

export function parseRegion(buffer: ArrayBuffer, records: PopulationRecords): WalkRegion {
  const { header, column } = readContainer(buffer, regionHeaderSchema);
  if (header.populationBuildId !== records.buildId) {
    throw new DataError("walks belong to another build of the population");
  }
  const row = column("tripRow");
  const status = column("tripStatus");
  const walkWay = column("walkWay");
  const metres = Float64Array.from(column("wayDecimetres"), (value) => value / 10);
  const first = positions(column("wayLines"));
  const wayLine = column("wayLine");
  const shapes = lineShapes(column, "line", DEGREE);
  const kind = column("lineKind");
  const ids = column("lineId");
  if (
    status.length !== row.length ||
    first.length !== metres.length + 1 ||
    first.at(-1) !== wayLine.length ||
    kind.length !== shapes.count ||
    ids.length !== shapes.count * 16
  ) {
    throw new DataError("walks have tables that do not fit together");
  }

  const walk = new Int32Array(row.length).fill(-1);
  const trip = new Uint32Array(walkWay.length);
  const { person, trip: trips } = records;
  let count = 0;
  for (let index = 0; index < row.length; index++) {
    const number = row[index]!;
    const home = number < trips.count ? person.home[trips.person[number]!]! : -1;
    if (
      home < 0 ||
      trips.origin[number] !== home ||
      trips.destination[number] !== home ||
      records.zone.number[home] !== header.commune
    ) {
      throw new DataError("a walk does not belong to a trip inside its commune");
    }
    if (status[index]! >= WALK_STATUSES.length) throw new DataError("unknown walk status");
    if (status[index] !== WALKED) continue;
    trip[count] = number;
    walk[index] = count++;
  }
  if (count !== walkWay.length || walkWay.some((value) => value >> 1 >= metres.length)) {
    throw new DataError("walks have no way");
  }
  return {
    commune: header.commune,
    trips: { count: row.length, row, status, walk },
    walks: {
      count,
      trip,
      way: Uint32Array.from(walkWay, (value) => value >> 1),
      backwards: Uint8Array.from(walkWay, (value) => value & 1),
    },
    ways: {
      count: metres.length,
      metres,
      first,
      line: Uint32Array.from(wayLine, (value) => value >> 1),
      shapes: join(first, wayLine, shapes),
    },
    lines: {
      kind,
      length: (line) => shapes.along[shapes.first[line + 1]! - 1]!,
      id: (line) => uuid(ids, line * 16),
    },
  };
}

/** Puts the lines of every way one after the other. Each has to begin where the last one ended. */
function join(first: Uint32Array, wayLine: Ints, lines: Legs): Legs {
  const count = first.length - 1;
  const points = new Uint32Array(count + 1);
  for (let way = 0; way < count; way++) {
    let total = 1;
    for (let row = first[way]!; row < first[way + 1]!; row++) {
      const line = wayLine[row]! >> 1;
      if (line >= lines.count) throw new DataError("a way uses an unknown line");
      total += lines.first[line + 1]! - lines.first[line]! - 1;
    }
    points[way + 1] = points[way]! + total;
  }
  const size = points[count]!;
  const x = new Float32Array(size);
  const y = new Float32Array(size);
  const along = new Float32Array(size);
  let target = 0;
  for (let way = 0; way < count; way++) {
    const start = target;
    let distance = 0;
    for (let row = first[way]!; row < first[way + 1]!; row++) {
      const line = wayLine[row]! >> 1;
      const against = (wayLine[row]! & 1) === 1;
      const low = lines.first[line]!;
      const high = lines.first[line + 1]! - 1;
      const step = against ? -1 : 1;
      let point = against ? high : low;
      if (target === start) {
        x[target] = lines.x[point]!;
        y[target++] = lines.y[point]!;
      } else if (x[target - 1] !== lines.x[point] || y[target - 1] !== lines.y[point]) {
        throw new DataError("a way has a gap");
      }
      for (let rest = high - low; rest > 0; rest--) {
        point += step;
        x[target] = lines.x[point]!;
        y[target] = lines.y[point]!;
        distance += Math.hypot(x[target]! - x[target - 1]!, y[target]! - y[target - 1]!);
        along[target++] = distance;
      }
    }
    if (target === start || distance === 0) throw new DataError("a way has no length");
  }
  return { count, first: points, x, y, along };
}

function uuid(bytes: Ints, start: number): string {
  const hex = Array.from({ length: 16 }, (_, index) =>
    bytes[start + index]!.toString(16).padStart(2, "0"),
  ).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}
