/** Every drive that is under way in one hour. The writer is `roads/export.py` of the pipeline. */
import { z } from "zod";
import { readContainer } from "../../../domain/container";
import { DataError } from "../../../domain/load";
import { roadHeaderSchema, sameBuild, type Network } from "./network";

type Ints = ArrayLike<number>;

/** Ends a route in `turns`. */
export const END = 255;

export type CarHour = {
  readonly hour: number;
  readonly count: number;
  /** Driver, by number in the whole population, ascending. */
  readonly person: Ints;
  /** Which trip of the driver's day it is. */
  readonly trip: Ints;
  /** Milliseconds since midnight, always whole seconds. */
  readonly start: Uint32Array;
  readonly firstEdge: Ints;
  /** Where the car joins the first edge and leaves the last one, in thousandths. */
  readonly begin: Ints;
  readonly end: Ints;
  /**
   * Pairs: how many times the car goes the usual way, then which other way it takes, by how usual that
   * is. `END` instead of a way ends the route.
   */
  readonly turns: Ints;
  /** First pair of every drive. */
  readonly first: Uint32Array;
};

export function parseCars(buffer: ArrayBuffer, network: Network, hour: number): CarHour {
  const { header, column } = readContainer(
    buffer,
    roadHeaderSchema.extend({ hour: z.number().int() }),
  );
  sameBuild(header.buildId, network, "the cars");
  if (header.hour !== hour) throw new DataError("the cars belong to another hour");
  const person = column("person");
  const minute = column("startMinute");
  const second = column("startSecond");
  const turns = column("turns");
  const trip = column("trip");
  const firstEdge = column("firstEdge");
  const begin = column("begin");
  const end = column("end");
  const count = person.length;
  if ([minute, second, trip, firstEdge, begin, end].some((values) => values.length !== count)) {
    throw new DataError("the cars have tables that do not fit together");
  }
  const first = new Uint32Array(count);
  let row = 0;
  for (let pair = 0, fresh = true; pair < turns.length; pair += 2) {
    if (fresh) first[row++] = pair;
    fresh = turns[pair + 1] === END;
  }
  if (row !== count || (count > 0 && turns[turns.length - 1] !== END)) {
    throw new DataError("the cars have a route without a driver");
  }
  return {
    hour,
    count,
    person,
    trip,
    start: Uint32Array.from(minute, (value, index) => (value * 60 + second[index]!) * 1000),
    firstEdge,
    begin,
    end,
    turns,
    first,
  };
}
