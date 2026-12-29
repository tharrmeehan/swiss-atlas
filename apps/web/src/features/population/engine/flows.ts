/** Trips between zones, added up over a stretch of the modelled day. */
import type { PopulationRecords } from "../data/records";
import { DAY_MINUTES } from "./presence";

export type Flow = {
  from: number;
  to: number;
  /** Thousandths of trips. */
  weight: number;
  /** Trips of the sample behind this sum. */
  records: number;
};

export type FlowQuery = {
  /** Trips that depart from this minute on, up to but not including the second one. */
  start: number;
  end: number;
  /** Position among the activities, or `null` for every purpose. */
  purpose: number | null;
  /** Only trips that start or end in one of these zones. */
  touching?: ReadonlySet<number>;
};

export class FlowIndex {
  readonly #records: PopulationRecords;
  /** Trips in order of departure. */
  readonly #trips: Uint32Array;
  readonly #first: Uint32Array;

  constructor(records: PopulationRecords) {
    this.#records = records;
    const { trip } = records;
    const first = new Uint32Array(DAY_MINUTES + 1);
    for (let row = 0; row < trip.count; row++) first[trip.departure[row]! + 1]!++;
    for (let minute = 0; minute < DAY_MINUTES; minute++) first[minute + 1]! += first[minute]!;
    const next = first.slice();
    const trips = new Uint32Array(trip.count);
    for (let row = 0; row < trip.count; row++) trips[next[trip.departure[row]!]!++] = row;
    this.#first = first;
    this.#trips = trips;
  }

  /** One entry per pair of zones, largest first. A trip within a commune has equal ends. */
  between({ start, end, purpose, touching }: FlowQuery): Flow[] {
    const { trip, person, zones } = this.#records;
    const sums = new Map<number, Flow>();
    for (let index = this.#first[start]!; index < this.#first[end]!; index++) {
      const row = this.#trips[index]!;
      if (purpose !== null && trip.purpose[row] !== purpose) continue;
      const from = trip.origin[row]!;
      const to = trip.destination[row]!;
      if (touching && !touching.has(from) && !touching.has(to)) continue;
      const weight = person.weight[trip.person[row]!]!;
      const key = from * zones + to;
      const known = sums.get(key);
      if (known) {
        known.weight += weight;
        known.records++;
      } else {
        sums.set(key, { from, to, weight, records: 1 });
      }
    }
    return [...sums.values()].sort((a, b) => b.weight - a.weight || a.from - b.from || a.to - b.to);
  }
}
