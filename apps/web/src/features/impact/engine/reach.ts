/**
 * Earliest arrival from one station to every other one, over the whole rail timetable of a day.
 *
 * A connection is one train between two stops. Scanning all of them once in the order they depart
 * finds the earliest arrival everywhere, with any number of changes (Connection Scan). Nothing is
 * pruned, so a station that was not reached is known to be out of reach within the time scanned.
 * Among ways that arrive at the same time, one with fewer changes is kept where it is met.
 *
 * Potential access only: a search belongs to nobody, takes no seat and is no trip.
 */
import type { Timetable } from "../../mobility/data/timetable";
import { NO_ALIGHTING, NO_BOARDING } from "../../mobility/data/timetable";
import { closedAt, publishedMinutes } from "../../mobility/engine/journey";
import type { ServiceCalendar } from "../../mobility/engine/time";
import { formatTripInstanceId, parseTripInstanceId } from "../../scenarios/engine/schema";
import {
  DEFAULT_MIN_TRANSFER_S,
  type HypotheticalTripSpec,
  type TransitItinerary,
  type TransitLeg,
  type TripDelaySpec,
} from "../../scenarios/engine/transit";

/** Long enough to name the next arrival of somebody who missed a train by an hour. */
export const HORIZON_S = 3 * 3600;
export const NEVER = -1;
const BOARD = 1;
const ALIGHT = 2;

/** Trains, one row per run, and their connections in the order they depart. Seconds after `epoch`. */
export type RailDay = {
  readonly timetable: Timetable;
  readonly calendar: ServiceCalendar;
  readonly feedVersion: string;
  readonly serviceDate: string;
  /** Midnight at the start of the service date. */
  readonly epoch: number;
  /** National numbers of the stations. Rows below refer to this list. */
  readonly stations: readonly number[];
  readonly rowOf: ReadonlyMap<number, number>;
  /** Stations where a train of the service date lets people off. */
  readonly served: ReadonlySet<number>;
  /** Stations where a train of the service date takes people on. */
  readonly starts: ReadonlySet<number>;
  readonly runs: { readonly trip: Int32Array; readonly day: Int32Array };
  readonly connections: Connections;
  /** Up to here every train is known. Later the timetable may end. */
  readonly knownUntil: number;
};

export type Connections = {
  readonly count: number;
  readonly departure: Int32Array;
  readonly arrival: Int32Array;
  readonly from: Int32Array;
  readonly to: Int32Array;
  readonly run: Int32Array;
  /** Stop of the trip where the connection starts. */
  readonly position: Int32Array;
  readonly open: Uint8Array;
};

/** What a scenario changes about trains. */
export type SupplyEdits = {
  readonly canceled: readonly string[];
  readonly delays: readonly (readonly [string, TripDelaySpec])[];
  readonly additions: readonly HypotheticalTripSpec[];
};

export const NO_EDITS: SupplyEdits = { canceled: [], delays: [], additions: [] };

/** Trains that an edit removes, and connections it adds in order of departure. */
export type Overlay = {
  readonly removed: ReadonlySet<number>;
  readonly added: Connections;
  /** What the runs of `added` are: rows after those of the day. */
  readonly runs: readonly { trip: number; day: number; id: string; headsign?: string }[];
};

export type ReachSearch = {
  /** Seconds from the requested departure, by station row. `NEVER` where nothing was found. */
  readonly elapsed: Int32Array;
  /** Every arrival within this many seconds has been found. */
  readonly proven: number;
  /** Connections where the last train to a station was entered and left. */
  readonly entered: Int32Array;
  readonly left: Int32Array;
  readonly scanned: number;
};

export function buildRailDay(
  timetable: Timetable,
  calendar: ServiceCalendar,
  feedVersion: string,
  serviceDate: string,
): RailDay {
  const day = calendar.dayIndex(serviceDate);
  if (day === null) throw new Error(`The timetable does not cover ${serviceDate}`);
  const epoch = calendar.midnight(day);
  const stations: number[] = [];
  const rowOf = new Map<number, number>();
  const row = (stop: number) => {
    const number = timetable.stops.number[stop]!;
    let found = rowOf.get(number);
    if (found === undefined) {
      found = stations.length;
      stations.push(number);
      rowOf.set(number, found);
    }
    return found;
  };
  const served = new Set<number>();
  const starts = new Set<number>();
  const runs: { trip: number; day: number }[] = [];
  const rows: ConnectionRow[] = [];
  const { trips, journeys, patterns, routes } = timetable;
  // Trains of the evening before run past midnight, and those after midnight belong to the next day.
  for (let current = day - 1; current <= day + 1; current++) {
    for (let trip = 0; trip < trips.count; trip++) {
      if (!timetable.runsOn(trip, current)) continue;
      const journey = trips.journey[trip]!;
      if (routes[journeys.route[journey]!]!.onRequest) continue;
      const run = runs.length;
      const before = rows.length;
      pushRun(rows, timetable, calendar, trip, current, run, epoch, row);
      if (rows.length > before) runs.push({ trip, day: current });
      if (current !== day) continue;
      const first = patterns.first[journeys.pattern[journey]!]!;
      const end = patterns.first[journeys.pattern[journey]! + 1]!;
      for (let at = first; at < end; at++) {
        const number = timetable.stops.number[patterns.stop[at]!]!;
        const closed = closedAt(timetable, trip, at - first);
        if (at > first && (closed & NO_ALIGHTING) === 0) served.add(number);
        if (at + 1 < end && (closed & NO_BOARDING) === 0) starts.add(number);
      }
    }
  }
  const last = Math.min(day + 2, calendar.dayCount);
  return {
    timetable,
    calendar,
    feedVersion,
    serviceDate,
    epoch,
    stations,
    rowOf,
    served,
    starts,
    runs: {
      trip: Int32Array.from(runs, (run) => run.trip),
      day: Int32Array.from(runs, (run) => run.day),
    },
    connections: inOrder(rows),
    knownUntil: (calendar.midnight(last) - epoch) / 1000,
  };
}

type ConnectionRow = [
  departure: number,
  arrival: number,
  from: number,
  to: number,
  run: number,
  position: number,
  open: number,
];

function pushRun(
  rows: ConnectionRow[],
  timetable: Timetable,
  calendar: ServiceCalendar,
  trip: number,
  day: number,
  run: number,
  epoch: number,
  row: (stop: number) => number,
  delay?: TripDelaySpec,
): void {
  const { trips, journeys, patterns } = timetable;
  const pattern = journeys.pattern[trips.journey[trip]!]!;
  const first = patterns.first[pattern]!;
  const length = patterns.first[pattern + 1]! - first;
  const late = (position: number, departing: boolean) =>
    delay &&
    (delay.fromStopSequence === 0 ||
      position > delay.fromStopSequence ||
      (departing && position === delay.fromStopSequence))
      ? delay.delaySeconds
      : 0;
  let [, leaving] = publishedMinutes(timetable, calendar, trip, day, 0);
  for (let position = 0; position + 1 < length; position++) {
    const [arriving, next] = publishedMinutes(timetable, calendar, trip, day, position + 1);
    const departure = (leaving - epoch) / 1000 + late(position, true);
    leaving = next;
    // Nobody asks for a departure before the service date.
    if (departure < 0) continue;
    rows.push([
      departure,
      (arriving - epoch) / 1000 + late(position + 1, false),
      row(patterns.stop[first + position]!),
      row(patterns.stop[first + position + 1]!),
      run,
      position,
      ((closedAt(timetable, trip, position) & NO_BOARDING) === 0 ? BOARD : 0) |
        ((closedAt(timetable, trip, position + 1) & NO_ALIGHTING) === 0 ? ALIGHT : 0),
    ]);
  }
}

function inOrder(rows: ConnectionRow[]): Connections {
  // A train that needs less than a minute has two connections at the same time: keep their order.
  rows.sort((a, b) => a[0] - b[0] || a[4] - b[4] || a[5] - b[5]);
  const column = (index: number) => Int32Array.from(rows, (row) => row[index]!);
  return {
    count: rows.length,
    departure: column(0),
    arrival: column(1),
    from: column(2),
    to: column(3),
    run: column(4),
    position: column(5),
    open: Uint8Array.from(rows, (row) => row[6]),
  };
}

/** Throws for a train that does not run, so that an edit can never be left out without notice. */
export function overlayOf(day: RailDay, edits: SupplyEdits): Overlay {
  const removed = new Set<number>();
  const rows: ConnectionRow[] = [];
  const runs: Overlay["runs"][number][] = [];
  const base = day.runs.trip.length;
  const find = (id: string): number => {
    const ref = parseTripInstanceId(id);
    const service = ref && day.calendar.dayIndex(ref.serviceDate);
    const run =
      ref?.feedVersion === day.feedVersion && ref.mode === day.timetable.mode
        ? day.runs.trip.findIndex((trip, row) => trip === ref.trip && day.runs.day[row] === service)
        : -1;
    if (run < 0) throw new Error(`Train ${id} does not run on ${day.serviceDate}`);
    return run;
  };
  const add = (run: number, id: string, delay: TripDelaySpec, headsign?: string) => {
    const trip = day.runs.trip[run]!;
    const service = day.runs.day[run]!;
    pushRun(
      rows,
      day.timetable,
      day.calendar,
      trip,
      service,
      base + runs.length,
      day.epoch,
      (stop) => day.rowOf.get(day.timetable.stops.number[stop]!)!,
      delay,
    );
    runs.push({ trip, day: service, id, ...(headsign === undefined ? {} : { headsign }) });
  };
  for (const id of edits.canceled) removed.add(find(id));
  for (const [id, delay] of edits.delays) {
    const run = find(id);
    if (removed.has(run)) continue;
    removed.add(run);
    add(run, id, delay);
  }
  for (const extra of edits.additions) {
    add(
      find(extra.templateTripInstanceId),
      extra.newTripInstanceId,
      { fromStopSequence: 0, delaySeconds: extra.departureShiftSeconds },
      extra.label ?? "extra",
    );
  }
  return { removed, added: inOrder(rows), runs };
}

export type SearchLimits = {
  readonly horizonSeconds?: number;
  readonly minTransferSeconds?: number;
  /** Stops early. What was not reached until then stays unknown. */
  readonly maxConnections?: number;
};

/** `departure` in seconds after the start of the service date. */
export function searchReach(
  day: RailDay,
  origin: number,
  departure: number,
  overlay?: Overlay,
  limits: SearchLimits = {},
): ReachSearch {
  const horizon = limits.horizonSeconds ?? HORIZON_S;
  const change = limits.minTransferSeconds ?? DEFAULT_MIN_TRANSFER_S;
  const budget = limits.maxConnections ?? Infinity;
  const size = day.stations.length;
  const elapsed = new Int32Array(size).fill(NEVER);
  const entered = new Int32Array(size).fill(NEVER);
  const left = new Int32Array(size).fill(NEVER);
  const start = day.rowOf.get(origin);
  if (start === undefined) return { elapsed, proven: 0, entered, left, scanned: 0 };

  const aboard = new Int32Array(day.runs.trip.length + (overlay?.runs.length ?? 0)).fill(NEVER);
  // Trains taken to get to a station, and before entering a run.
  const legs = new Uint8Array(size);
  const before = new Uint8Array(aboard.length);
  const main = day.connections;
  const extra = overlay?.added;
  const until = Math.min(departure + horizon, day.knownUntil);
  let a = lowerBound(main.departure, departure);
  let b = extra ? lowerBound(extra.departure, departure) : 0;
  let scanned = 0;
  let proven = Math.max(0, until - departure);
  elapsed[start] = 0;
  for (;;) {
    const nextMain = a < main.count ? main.departure[a]! : Infinity;
    const nextExtra = extra && b < extra.count ? extra.departure[b]! : Infinity;
    const time = Math.min(nextMain, nextExtra);
    if (time > until) break;
    if (scanned >= budget) {
      // Whatever leaves from now on arrives no earlier than now.
      proven = Math.max(0, time - departure - 1);
      break;
    }
    scanned++;
    const own = nextMain <= nextExtra;
    const table = own ? main : extra!;
    const at = own ? a++ : b++;
    const run = table.run[at]!;
    if (own && overlay?.removed.has(run)) continue;
    // Rows of an overlay count on from those of the day.
    const id = own ? at : main.count + at;
    const from = table.from[at]!;
    const open = table.open[at]!;
    // Whoever sits in a train that also stops where the way is shorter gets on there instead.
    if ((open & BOARD) !== 0 && (aboard[run] === NEVER || legs[from]! < before[run]!)) {
      const there = elapsed[from]!;
      if (from === start || (there !== NEVER && departure + there + change <= time)) {
        aboard[run] = id;
        before[run] = legs[from]!;
      }
    }
    if (aboard[run] === NEVER) continue;
    if ((open & ALIGHT) === 0) continue;
    const to = table.to[at]!;
    const took = table.arrival[at]! - departure;
    const count = before[run]! + 1;
    const known = elapsed[to]!;
    if (known !== NEVER && (known < took || (known === took && legs[to]! <= count))) continue;
    elapsed[to] = took;
    legs[to] = count;
    entered[to] = aboard[run]!;
    left[to] = id;
  }
  return { elapsed, proven, entered, left, scanned };
}

/** The trains of the fastest way that `searchReach` found, as an itinerary from station to station. */
export function itineraryTo(
  day: RailDay,
  origin: number,
  destination: number,
  departure: number,
  search: ReachSearch,
  overlay?: Overlay,
): TransitItinerary | null {
  const start = day.rowOf.get(origin);
  let at = day.rowOf.get(destination);
  if (start === undefined || at === undefined || at === start || search.left[at] === NEVER) {
    return null;
  }
  const elapsed = search.elapsed[at]!;
  const legs: TransitLeg[] = [];
  while (at !== start) {
    const enter: number = search.entered[at]!;
    legs.unshift(legOf(day, enter, search.left[at]!, overlay));
    at = connection(day, enter, overlay).from;
  }
  const startMs = day.epoch + departure * 1000;
  const waits = legs.map(
    (leg, index) => (leg.departureMs - (legs[index - 1]?.arrivalMs ?? startMs)) / 1000,
  );
  const changes = waits.slice(1);
  return {
    key: legs.map((leg) => leg.tripInstanceId).join(">"),
    legs,
    transfers: legs.length - 1,
    startMs,
    arrivalMs: startMs + elapsed * 1000,
    elapsedSeconds: elapsed,
    waitSeconds: waits.reduce((sum, wait) => sum + wait, 0),
    walkSeconds: 0,
    rideSeconds: legs.reduce((sum, leg) => sum + (leg.arrivalMs - leg.departureMs) / 1000, 0),
    transferMarginSeconds:
      changes.length === 0 ? null : Math.min(...changes) - DEFAULT_MIN_TRANSFER_S,
  };
}

function connection(day: RailDay, id: number, overlay?: Overlay) {
  const own = id < day.connections.count;
  const table = own ? day.connections : overlay!.added;
  const at = own ? id : id - day.connections.count;
  return {
    from: table.from[at]!,
    run: table.run[at]!,
    position: table.position[at]!,
    departure: table.departure[at]!,
    arrival: table.arrival[at]!,
  };
}

function legOf(day: RailDay, enter: number, leave: number, overlay?: Overlay): TransitLeg {
  const { timetable, calendar } = day;
  const first = connection(day, enter, overlay);
  const last = connection(day, leave, overlay);
  const known = day.runs.trip.length;
  const changed = first.run >= known ? overlay!.runs[first.run - known]! : undefined;
  const trip = changed?.trip ?? day.runs.trip[first.run]!;
  const service = changed?.day ?? day.runs.day[first.run]!;
  const { trips, journeys, patterns, stops } = timetable;
  const journey = trips.journey[trip]!;
  const route = timetable.routes[journeys.route[journey]!]!;
  const stopAt = (position: number) =>
    patterns.stop[patterns.first[journeys.pattern[journey]!]! + position]!;
  const board = stopAt(first.position);
  const alight = stopAt(last.position + 1);
  const headsign = journeys.headsign(journey);
  const hypothetical = changed?.headsign !== undefined;
  return {
    trip,
    day: service,
    tripInstanceId:
      changed?.id ??
      formatTripInstanceId(day.feedVersion, timetable.mode, trip, calendar.date(service)),
    route,
    agency: timetable.agencies[route.agency]!,
    headsign: hypothetical ? `${headsign} (${changed.headsign})` : headsign,
    trainNumber: hypothetical ? null : trips.number?.[trip] || null,
    ...(hypothetical ? { hypothetical } : {}),
    boardPosition: first.position,
    alightPosition: last.position + 1,
    boardStopNumber: stops.number[board]!,
    boardStopName: stops.name(board),
    boardPlatform: stops.platform(board),
    alightStopNumber: stops.number[alight]!,
    alightStopName: stops.name(alight),
    alightPlatform: stops.platform(alight),
    departureMs: day.epoch + first.departure * 1000,
    arrivalMs: day.epoch + last.arrival * 1000,
  };
}

function lowerBound(values: Int32Array, wanted: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (values[middle]! < wanted) low = middle + 1;
    else high = middle;
  }
  return low;
}
