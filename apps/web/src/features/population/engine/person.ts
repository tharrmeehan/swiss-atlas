/** The household and the day of one fictional resident. */
import { EDUCATION, HOME, WORK, type PopulationRecords } from "../data/records";
import { DAY_MINUTES } from "./presence";

/** A stretch of the day: at a place, or on the way between two. The end is exclusive. */
export type Episode = { start: number; end: number } & (
  | { kind: "stay"; activity: number; zone: number }
  /** `trip` is the number of the trip in the records. */
  | { kind: "trip"; trip: number; purpose: number; from: number; to: number }
);

export type Person = {
  person: number;
  home: number;
  age: number;
  role: number;
  work: number | null;
  education: number | null;
  /** Thousandths of residents this record stands for. */
  weight: number;
  householdSize: number;
  /** Records of the same household, including this one. */
  household: number[];
  episodes: Episode[];
};

export function describePerson(records: PopulationRecords, person: number): Person | null {
  if (!Number.isInteger(person) || person < 0 || person >= records.person.count) return null;
  const { person: people, household, trip } = records;
  const own = people.household[person]!;
  const home = people.home[person]!;
  const first = household.firstPerson[own]!;
  const episodes: Episode[] = [];
  let place: { activity: number; zone: number } = { activity: HOME, zone: home };
  let since = 0;
  for (let row = people.firstTrip[person]!; row < people.firstTrip[person + 1]!; row++) {
    const start = trip.departure[row]!;
    const end = start + trip.minutes[row]!;
    if (start > since) episodes.push({ kind: "stay", start: since, end: start, ...place });
    const to = trip.destination[row]!;
    episodes.push({
      kind: "trip",
      trip: row,
      start,
      end,
      purpose: trip.purpose[row]!,
      from: place.zone,
      to,
    });
    place = { activity: trip.activity[row]!, zone: to };
    since = end;
  }
  episodes.push({ kind: "stay", start: since, end: DAY_MINUTES, ...place });
  return {
    person,
    home,
    age: people.age[person]!,
    role: people.role[person]!,
    work: people.work[person]! < 0 ? null : people.work[person]!,
    education: people.education[person]! < 0 ? null : people.education[person]!,
    weight: people.weight[person]!,
    householdSize: household.size[own]!,
    household: Array.from({ length: household.size[own]! }, (_, index) => first + index),
    episodes,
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
