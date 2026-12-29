/** Picks example residents of a place. */
import type { PopulationRecords } from "../data/records";

/** Examples are spread over a place, so that neighbours in the list are no neighbours in a home. */
const STRIDE = 7919;

export function recordsIn({ zone, household }: PopulationRecords, index: number): number {
  return (
    household.firstPerson[zone.firstHousehold[index + 1]!]! -
    household.firstPerson[zone.firstHousehold[index]!]!
  );
}

/** Household weights count once per household; age totals count once per member. */
export function demographics(
  { zone, household, person }: PopulationRecords,
  zones: readonly number[],
) {
  let homes = 0,
    records = 0,
    children = 0,
    older = 0;
  for (const index of zones) {
    const first = zone.firstHousehold[index]!;
    const end = zone.firstHousehold[index + 1]!;
    records += end - first;
    for (let row = first; row < end; row++) homes += household.weight[row]!;
    for (let row = household.firstPerson[first]!; row < household.firstPerson[end]!; row++) {
      if (person.age[row] === 0) children += person.weight[row]!;
      if (person.age[row]! >= 6) older += person.weight[row]!;
    }
  }
  return { homes, records, children, older };
}

/** People of some communes in a fixed, mixed order. The same page always shows the same people. */
export function examples(
  records: PopulationRecords,
  zones: readonly number[],
  page: number,
  size: number,
): number[] {
  const counts = zones.map((zone) => recordsIn(records, zone));
  const total = counts.reduce((sum, count) => sum + count, 0);
  const chosen = new Set<number>();
  for (let step = page * size; step < (page + 1) * size && total > 0; step++) {
    let position = (step * STRIDE) % total;
    let index = 0;
    while (position >= counts[index]!) position -= counts[index++]!;
    const first = records.zone.firstHousehold[zones[index]!]!;
    chosen.add(records.household.firstPerson[first]! + position);
  }
  return [...chosen];
}
