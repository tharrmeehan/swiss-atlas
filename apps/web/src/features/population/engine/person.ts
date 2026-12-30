/**
 * The household and the day of one fictional resident.
 *
 * People are counted through the whole population. The sample on the map holds some of them, and the
 * file of a commune all who live there. Both describe the same person.
 */
import {
  EDUCATION,
  HOME,
  WEIGHT_UNIT,
  WORK,
  type CommuneRecords,
  type PopulationRecords,
} from "../data/records";
import { DAY_MINUTES } from "./presence";

/** A stretch of the day: at a place, or on the way between two. The end is exclusive. */
export type Episode = { start: number; end: number } & (
  | { kind: "stay"; activity: number; zone: number }
  /** `trip` counts the trips of the day from 0. */
  | { kind: "trip"; trip: number; purpose: number; from: number; to: number }
);

export type Person = {
  /** Number in the whole population. */
  person: number;
  /** Row in the sample on the map, or `null` for somebody who is not in it. */
  sampled: number | null;
  home: number;
  age: number;
  role: number;
  work: number | null;
  education: number | null;
  /** Thousandths of residents the record stands for on the map. One person outside the sample. */
  weight: number;
  householdSize: number;
  /** Numbers of the same household, including this one. */
  household: number[];
  episodes: Episode[];
  /** For every trip of the day, whether it is made by car. `null` while that is not known. */
  driven: boolean[] | null;
};

/** Row of somebody in the sample, by the number in the whole population, or `null`. */
export function sampledRow({ household }: PopulationRecords, person: number): number | null {
  let [low, high] = [0, household.count];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (household.number[middle]! <= person) low = middle + 1;
    else high = middle;
  }
  const own = low - 1;
  if (own < 0) return null;
  const member = person - household.number[own]!;
  return member < household.size[own]! ? household.firstPerson[own]! + member : null;
}

/** Number in the whole population of a row of the sample. */
export function numberOf({ household, person }: PopulationRecords, row: number): number {
  const own = person.household[row]!;
  return household.number[own]! + row - household.firstPerson[own]!;
}

type Trips = {
  departure: ArrayLike<number>;
  minutes: ArrayLike<number>;
  destination: ArrayLike<number>;
  activity: ArrayLike<number>;
  purpose: ArrayLike<number>;
};

function day(trips: Trips, first: number, end: number, home: number): Episode[] {
  const episodes: Episode[] = [];
  let place: { activity: number; zone: number } = { activity: HOME, zone: home };
  let since = 0;
  for (let row = first; row < end; row++) {
    const start = trips.departure[row]!;
    const arrival = start + trips.minutes[row]!;
    if (start > since) episodes.push({ kind: "stay", start: since, end: start, ...place });
    const to = trips.destination[row]!;
    episodes.push({
      kind: "trip",
      trip: row - first,
      start,
      end: arrival,
      purpose: trips.purpose[row]!,
      from: place.zone,
      to,
    });
    place = { activity: trips.activity[row]!, zone: to };
    since = arrival;
  }
  episodes.push({ kind: "stay", start: since, end: DAY_MINUTES, ...place });
  return episodes;
}

const members = (first: number, size: number) =>
  Array.from({ length: size }, (_, index) => first + index);
const known = (zone: number) => (zone < 0 ? null : zone);

/** Somebody of the sample. */
export function describeSampled(records: PopulationRecords, row: number): Person | null {
  if (!Number.isInteger(row) || row < 0 || row >= records.person.count) return null;
  const { person: people, household, trip } = records;
  const own = people.household[row]!;
  const home = people.home[row]!;
  return {
    person: numberOf(records, row),
    sampled: row,
    home,
    age: people.age[row]!,
    role: people.role[row]!,
    work: known(people.work[row]!),
    education: known(people.education[row]!),
    weight: people.weight[row]!,
    householdSize: household.size[own]!,
    household: members(household.number[own]!, household.size[own]!),
    episodes: day(trip, people.firstTrip[row]!, people.firstTrip[row + 1]!, home),
    driven: null,
  };
}

/** Anybody, from the file of the home commune. */
export function describeResident(
  commune: CommuneRecords,
  records: PopulationRecords,
  person: number,
): Person | null {
  const row = person - commune.base;
  if (!Number.isInteger(row) || row < 0 || row >= commune.age.length) return null;
  const own = commune.household[row]!;
  const sampled = sampledRow(records, person);
  const [first, end] = [commune.firstTrip[row]!, commune.firstTrip[row + 1]!];
  return {
    person,
    sampled,
    home: commune.zone,
    age: commune.age[row]!,
    role: commune.role[row]!,
    work: known(commune.work[row]!),
    education: known(commune.education[row]!),
    weight: sampled === null ? WEIGHT_UNIT : records.person.weight[sampled]!,
    householdSize: commune.householdSize[own]!,
    household: members(commune.base + commune.firstPerson[own]!, commune.householdSize[own]!),
    episodes: day(commune, first, end, commune.zone),
    driven: Array.from({ length: end - first }, (_, index) => commune.driven[first + index] === 1),
  };
}

export function episodeAt(person: Person, minute: number): Episode {
  return person.episodes.find((episode) => minute < episode.end) ?? person.episodes.at(-1)!;
}

/** Main place of work or study, if the day has one. */
export function mainDestination({ episodes, work, education }: Person): number | null {
  const main = episodes.find(
    (episode) =>
      episode.kind === "trip" && (episode.purpose === WORK || episode.purpose === EDUCATION),
  );
  return main?.kind === "trip" ? main.to : (work ?? education);
}
