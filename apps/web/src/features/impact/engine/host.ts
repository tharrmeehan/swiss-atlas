/** Runs the searches, in a worker. Keeps the trains of one day and the baseline of one question. */
import type { TransitItinerary } from "../../scenarios/engine/transit";
import { parseTimetable } from "../../mobility/data/timetable";
import { ServiceCalendar } from "../../mobility/engine/time";
import type { ReachTable } from "./dataset";
import {
  buildRailDay,
  itineraryTo,
  overlayOf,
  searchReach,
  type Overlay,
  type RailDay,
  type SupplyEdits,
} from "./reach";

export type OpenRequest = {
  readonly path: string;
  readonly timezone: string;
  readonly firstDate: string;
  readonly lastDate: string;
  readonly feedVersion: string;
};

export type ReachRequest = {
  readonly serviceDate: string;
  /** Instant of the requested departure. */
  readonly departure: number;
  /** National numbers of the stations to start from. */
  readonly origins: readonly number[];
  /** All stations that may count. Those without a train on the day are left out for both runs. */
  readonly candidates: readonly number[];
  readonly edits: SupplyEdits;
};

export type ReachAnswer = {
  /** The inventory, in the order of the candidates. */
  readonly destinations: readonly number[];
  readonly before: ReachTable;
  readonly after: ReachTable;
  /** Milliseconds, and connections looked at. */
  readonly work: { readonly ms: number; readonly scanned: number };
};

export type PathRequest = Omit<ReachRequest, "origins" | "candidates"> & {
  readonly origin: number;
  readonly destination: number;
};

export type PathAnswer = {
  readonly before: TransitItinerary | null;
  readonly after: TransitItinerary | null;
};

export class ReachHost {
  readonly #fetch: (path: string) => Promise<ArrayBuffer>;
  #opened: Promise<{ open: OpenRequest; day: (date: string) => RailDay }> | null = null;
  #baseline: { key: string; answer: Pick<ReachAnswer, "destinations" | "before"> } | null = null;
  #latest = 0;

  constructor(fetch: (path: string) => Promise<ArrayBuffer>) {
    this.#fetch = fetch;
  }

  async open(request: OpenRequest): Promise<void> {
    this.#opened = this.#load(request);
    await this.#opened;
  }

  /** `null` when a newer question arrived meanwhile. Nobody waits for the old one any more. */
  async reach(request: ReachRequest): Promise<ReachAnswer | null> {
    const asked = ++this.#latest;
    const { day } = await this.#ready();
    if (asked !== this.#latest) return null;
    const started = performance.now();
    const trains = day(request.serviceDate);
    const departure = secondsOf(trains, request.departure);
    const overlay = overlayOf(trains, request.edits);
    const key = JSON.stringify([request.serviceDate, departure, request.origins]);
    const kept = this.#baseline?.key === key ? this.#baseline.answer : null;
    const destinations =
      kept?.destinations ?? request.candidates.filter((number) => trains.served.has(number));
    let scanned = 0;
    const search = async (change?: Overlay): Promise<ReachTable | null> => {
      const table = emptyTable(request.origins.length * destinations.length);
      for (const [row, origin] of request.origins.entries()) {
        scanned += fill(table, row, trains, origin, destinations, departure, change);
        // Let a newer question in. It makes this one stop.
        await new Promise((resolve) => setTimeout(resolve));
        if (asked !== this.#latest) return null;
      }
      return table;
    };
    const before = kept?.before ?? (await search());
    if (!before) return null;
    this.#baseline = { key, answer: { destinations, before } };
    const after = await search(overlay);
    if (!after) return null;
    return { destinations, before, after, work: { ms: performance.now() - started, scanned } };
  }

  async path(request: PathRequest): Promise<PathAnswer> {
    const { day } = await this.#ready();
    const trains = day(request.serviceDate);
    const departure = secondsOf(trains, request.departure);
    const { origin, destination } = request;
    const way = (change?: Overlay) =>
      itineraryTo(
        trains,
        origin,
        destination,
        departure,
        searchReach(trains, origin, departure, change),
        change,
      );
    return { before: way(), after: way(overlayOf(trains, request.edits)) };
  }

  #ready() {
    if (!this.#opened) throw new Error("The timetable was not opened");
    return this.#opened;
  }

  async #load(open: OpenRequest) {
    const calendar = new ServiceCalendar(open.timezone, open.firstDate, open.lastDate);
    const timetable = parseTimetable(await this.#fetch(open.path), calendar.dayCount);
    let kept: RailDay | null = null;
    const day = (date: string) => {
      if (kept?.serviceDate !== date) {
        kept = buildRailDay(timetable, calendar, open.feedVersion, date);
      }
      return kept;
    };
    return { open, day };
  }
}

const secondsOf = (day: RailDay, instant: number) => Math.round((instant - day.epoch) / 1000);

function emptyTable(cells: number): ReachTable {
  return { seconds: new Int32Array(cells), proven: new Int32Array(cells) };
}

/** A station no train leaves on the day has no connector: everything from there stays unknown. */
function fill(
  table: ReachTable,
  row: number,
  day: RailDay,
  origin: number,
  destinations: readonly number[],
  departure: number,
  overlay?: Overlay,
): number {
  const { elapsed, proven, scanned } = searchReach(day, origin, departure, overlay);
  destinations.forEach((number, column) => {
    const cell = row * destinations.length + column;
    table.seconds[cell] = elapsed[day.rowOf.get(number)!]!;
    table.proven[cell] = day.starts.has(origin) ? proven : 0;
  });
  return scanned;
}
