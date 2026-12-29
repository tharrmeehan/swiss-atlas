/**
 * Roads, trips and cars of the region. The writer is `pipelines/geo/src/atlas_geo/roads/export.py`.
 *
 * A drive is a trip of the population. Who makes it and when the plan says so is read from there,
 * never from here. Times are milliseconds since midnight of the modelled day.
 *
 * A directed edge is twice the number of its segment, plus 1 against the direction it is drawn in.
 */
import { z } from "zod";
import { readContainer } from "../../../domain/container";
import { ROAD_STATUSES } from "../../../domain/contracts";
import { DataError } from "../../../domain/load";
import { lineShapes, type Legs } from "../../mobility/data/timetable";
import type { PopulationRecords } from "../../population/data/records";

export const roadsHeaderSchema = z.object({
  schemaVersion: z.literal("1.0"),
  buildId: z.string(),
  populationBuildId: z.string(),
  texts: z.array(z.string()),
});

export const MINUTE_MS = 60_000;
/** Positions on an edge are thousandths of its length. */
export const SHARE = 1000;
const DEGREE = 1_000_000;
const DRIVING = ROAD_STATUSES.indexOf("driving");
const TUNNEL = 1;
const BRIDGE = 2;

type Ints = ArrayLike<number>;

export type RoadRecords = {
  readonly buildId: string;
  readonly segments: {
    readonly count: number;
    /** Position in `ROAD_KINDS`. */
    readonly kind: Ints;
    readonly metres: Float64Array;
    readonly name: (segment: number) => string | null;
    readonly ref: (segment: number) => string | null;
    readonly tunnel: (segment: number) => boolean;
    readonly bridge: (segment: number) => boolean;
    /** Shapes of the segments that some route uses. They are the first ones. */
    readonly shapes: Legs;
  };
  readonly edges: {
    /** Milliseconds on a free road, or 0 where cars may not go this way. */
    readonly time: Uint32Array;
    /** Mapped speed limit in km/h, or 0 where the source has none. */
    readonly limit: Uint8Array;
    /** OpenStreetMap way and the positions it runs between, in the direction of travel. */
    readonly key: (edge: number) => string;
  };
  /** Every trip of the region's residents, by its number in the population, ascending. */
  readonly trips: {
    readonly count: number;
    readonly row: Ints;
    /** Position in `ROAD_STATUSES`. */
    readonly status: Ints;
    /** Row of the journey, or -1. */
    readonly journey: Int32Array;
  };
  readonly journeys: {
    readonly count: number;
    /** Number of the trip in the population. */
    readonly trip: Uint32Array;
    readonly car: Ints;
    readonly departure: Uint32Array;
    /** On free roads. */
    readonly arrival: Uint32Array;
    readonly planned: Uint32Array;
    readonly metres: Float64Array;
    /** With the limit at one place. Without a second run, the same as `arrival`. */
    readonly limitedArrival: Uint32Array;
  };
  readonly cars: {
    readonly count: number;
    readonly household: Ints;
    /** Journeys of car c in order of time: `journey[first[c]]` to `journey[first[c + 1] - 1]`. */
    readonly first: Uint32Array;
    readonly journey: Uint32Array;
  };
  /** Additional waiting in the second run: position in the route → milliseconds, by journey. */
  readonly waits: ReadonlyMap<number, ReadonlyMap<number, number>>;
};

export function parseRoads(buffer: ArrayBuffer, records: PopulationRecords): RoadRecords {
  const { header, column, has } = readContainer(buffer, roadsHeaderSchema);
  if (header.populationBuildId !== records.buildId) {
    throw new DataError("drives belong to another build of the population");
  }
  const way = column("segmentWay");
  const from = column("segmentFirst");
  const to = column("segmentLast");
  const kind = column("segmentKind");
  const name = column("segmentName");
  const ref = column("segmentRef");
  const flags = column("segmentFlags");
  const metres = Float64Array.from(column("segmentDecimetres"), (value) => value / 10);
  const time = woven(column("timeForward"), column("timeBackward"), Uint32Array);
  const limit = woven(column("limitForward"), column("limitBackward"), Uint8Array);
  const shapes = lineShapes(column, "line", DEGREE);
  const count = way.length;
  if (
    [from, to, kind, name, ref, flags, metres].some((values) => values.length !== count) ||
    time.length !== count * 2 ||
    limit.length !== count * 2 ||
    shapes.count > count
  ) {
    throw new DataError("roads have tables that do not fit together");
  }
  const text = (code: number) => (code === 0 ? null : (header.texts[code - 1] ?? null));

  const row = column("tripRow");
  const status = column("tripStatus");
  const car = column("journeyCar");
  const spent = column("journeyTime");
  const driven = column("journeyDecimetres");
  const household = column("carHousehold");
  if (status.length !== row.length || spent.length !== car.length || driven.length !== car.length) {
    throw new DataError("drives have tables that do not fit together");
  }
  const journey = new Int32Array(row.length).fill(-1);
  const trip = new Uint32Array(car.length);
  let journeys = 0;
  for (let index = 0; index < row.length; index++) {
    if (row[index]! >= records.trip.count || status[index]! >= ROAD_STATUSES.length) {
      throw new DataError("a drive belongs to an unknown trip or status");
    }
    if (status[index] !== DRIVING) continue;
    trip[journeys] = row[index]!;
    journey[index] = journeys++;
  }
  if (journeys !== car.length) throw new DataError("trips and journeys differ");

  const departure = Uint32Array.from(trip, (number) => records.trip.departure[number]! * MINUTE_MS);
  const planned = departure.map(
    (value, index) => value + records.trip.minutes[trip[index]!]! * MINUTE_MS,
  );
  const arrival = departure.map((value, index) => value + spent[index]!);
  const limitedArrival = arrival.slice();
  const waits = new Map<number, Map<number, number>>();
  if (has("waitJourney")) {
    const ordinal = column("waitOrdinal");
    const wait = column("waitTime");
    column("waitJourney").forEach((number, index) => {
      if (number >= journeys) throw new DataError("an unknown journey waits");
      limitedArrival[number]! += wait[index]!;
      const own = waits.get(number) ?? new Map<number, number>();
      own.set(ordinal[index]!, wait[index]!);
      waits.set(number, own);
    });
  }

  const first = new Uint32Array(household.length + 1);
  for (let index = 0; index < journeys; index++) {
    const person = records.trip.person[trip[index]!]!;
    if (records.person.household[person] !== household[car[index]!]) {
      throw new DataError("a car is driven by another household");
    }
    // The rest of the day counts on it: nobody is anywhere else than the plan says.
    if (limitedArrival[index]! > planned[index]!) throw new DataError("a drive ends too late");
    first[car[index]! + 1]!++;
  }
  for (let index = 0; index < household.length; index++) first[index + 1]! += first[index]!;
  const order = Uint32Array.from({ length: journeys }, (_, index) => index).sort(
    (a, b) => car[a]! - car[b]! || departure[a]! - departure[b]!,
  );
  return {
    buildId: header.buildId,
    segments: {
      count,
      kind,
      metres,
      name: (segment) => text(name[segment]!),
      ref: (segment) => text(ref[segment]!),
      tunnel: (segment) => (flags[segment]! & TUNNEL) !== 0,
      bridge: (segment) => (flags[segment]! & BRIDGE) !== 0,
      shapes,
    },
    edges: {
      time,
      limit,
      key: (edge) => {
        const segment = edge >> 1;
        const ends = [from[segment]!, to[segment]!];
        if (edge & 1) ends.reverse();
        return `${way[segment]!}/${ends.join("-")}`;
      },
    },
    trips: { count: row.length, row, status, journey },
    journeys: {
      count: journeys,
      trip,
      car,
      departure,
      arrival,
      planned,
      metres: Float64Array.from(driven, (value) => value / 10),
      limitedArrival,
    },
    cars: { count: household.length, household, first, journey: order },
    waits,
  };
}

/** Both directions of every segment next to each other, by directed edge. */
function woven<T extends Uint8Array | Uint32Array>(
  forward: Ints,
  backward: Ints,
  Type: new (length: number) => T,
): T {
  const result = new Type(forward.length + backward.length);
  for (let index = 0; index < forward.length; index++) {
    result[index * 2] = forward[index]!;
    result[index * 2 + 1] = backward[index]!;
  }
  return result;
}
