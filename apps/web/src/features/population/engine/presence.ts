/**
 * Who is where at a minute of the modelled day.
 *
 * Everybody is in exactly one state: at a place with an activity, or on the way. A person leaves in
 * the minute of the departure and is there again in the minute of the arrival. While on the way, a
 * person belongs to no place.
 */
import { ACTIVITIES } from "../../../domain/contracts";
import { HOME, type PopulationRecords } from "../data/records";

export const DAY_MINUTES = 24 * 60;
const KINDS = ACTIVITIES.length;
/** Position after the activities. */
export const TRAVELLING = KINDS;
export const STATES = KINDS + 1;
const CHECKPOINT_MINUTES = 30;

/** Sums of weights, in thousandths of residents. */
export type Presence = {
  minute: number;
  /** [zone × activity]: people at a place, wherever they live. */
  readonly there: Float64Array;
  /** [commune × state]: residents of a commune, wherever they are. */
  readonly residents: Float64Array;
};

export class PresenceEvaluator {
  readonly records: PopulationRecords;
  /** Departures and arrivals in order: trip × 2, plus 1 for an arrival. */
  readonly #events: Uint32Array;
  /** Events of minute m are rows first[m] to first[m + 1]. */
  readonly #first: Uint32Array;
  readonly #checkpoints: Presence[] = [];

  constructor(records: PopulationRecords) {
    this.records = records;
    const { trip } = records;
    const minuteOf = (event: number) => {
      const row = event >> 1;
      return trip.departure[row]! + (event & 1 ? trip.minutes[row]! : 0);
    };
    const first = new Uint32Array(DAY_MINUTES + 1);
    for (let event = 0; event < trip.count * 2; event++) first[minuteOf(event) + 1]!++;
    for (let minute = 0; minute < DAY_MINUTES; minute++) first[minute + 1]! += first[minute]!;
    const next = first.slice();
    const events = new Uint32Array(trip.count * 2);
    for (let event = 0; event < events.length; event++) events[next[minuteOf(event)]!++] = event;
    this.#first = first;
    this.#events = events;

    const running = this.#midnight();
    for (let minute = 0; minute < DAY_MINUTES; minute++) {
      this.#apply(running, minute, minute + 1);
      if (minute % CHECKPOINT_MINUTES === 0) this.#checkpoints.push(copy(running, minute));
    }
  }

  /** The result depends only on the minute, never on what was asked before. */
  at(minute: number, into?: Presence): Presence {
    const base = this.#checkpoints[Math.floor(minute / CHECKPOINT_MINUTES)]!;
    const result = into ?? copy(base, minute);
    if (into) {
      into.there.set(base.there);
      into.residents.set(base.residents);
    }
    result.minute = minute;
    this.#apply(result, base.minute + 1, minute + 1);
    return result;
  }

  /** Everybody at home, before the first event of the day. */
  #midnight(): Presence {
    const { communes, zones, person } = this.records;
    const there = new Float64Array(zones * KINDS);
    const residents = new Float64Array(communes * STATES);
    for (let row = 0; row < person.count; row++) {
      there[person.home[row]! * KINDS + HOME]! += person.weight[row]!;
      residents[person.home[row]! * STATES + HOME]! += person.weight[row]!;
    }
    return { minute: -1, there, residents };
  }

  #apply({ there, residents }: Presence, from: number, to: number): void {
    const { trip, person } = this.records;
    for (let index = this.#first[from]!; index < this.#first[to]!; index++) {
      const event = this.#events[index]!;
      const row = event >> 1;
      const who = trip.person[row]!;
      const weight = person.weight[who]!;
      const own = person.home[who]! * STATES;
      if (event & 1) {
        const activity = trip.activity[row]!;
        there[trip.destination[row]! * KINDS + activity]! += weight;
        residents[own + activity]! += weight;
        residents[own + TRAVELLING]! -= weight;
      } else {
        const activity = row === person.firstTrip[who] ? HOME : trip.activity[row - 1]!;
        there[trip.origin[row]! * KINDS + activity]! -= weight;
        residents[own + activity]! -= weight;
        residents[own + TRAVELLING]! += weight;
      }
    }
  }

  /** Residents of the whole country in each state for every minute, [minute × state]. */
  course(): Float64Array {
    const { trip, person } = this.records;
    const result = new Float64Array(DAY_MINUTES * STATES);
    const state = new Float64Array(STATES);
    for (let row = 0; row < person.count; row++) state[HOME]! += person.weight[row]!;
    for (let minute = 0; minute < DAY_MINUTES; minute++) {
      for (let index = this.#first[minute]!; index < this.#first[minute + 1]!; index++) {
        const event = this.#events[index]!;
        const row = event >> 1;
        const who = trip.person[row]!;
        const place =
          event & 1
            ? trip.activity[row]!
            : row === person.firstTrip[who]
              ? HOME
              : trip.activity[row - 1]!;
        const sign = event & 1 ? 1 : -1;
        state[place]! += sign * person.weight[who]!;
        state[TRAVELLING]! -= sign * person.weight[who]!;
      }
      result.set(state, minute * STATES);
    }
    return result;
  }
}

function copy({ there, residents }: Presence, minute: number): Presence {
  return { minute, there: there.slice(), residents: residents.slice() };
}

/** Sum over zones, one entry per activity or state. */
export function sumOver(values: Float64Array, zones: Iterable<number>, width: number): number[] {
  const result = new Array<number>(width).fill(0);
  for (const zone of zones) {
    for (let index = 0; index < width; index++) result[index]! += values[zone * width + index]!;
  }
  return result;
}
