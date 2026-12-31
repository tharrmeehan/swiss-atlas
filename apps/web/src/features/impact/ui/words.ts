/** The result of a view in one or two sentences. Says so when nothing changed or nothing is known. */
import { formatCount } from "../../../domain/format";
import { summarizeAccess, type Budget } from "../engine/access";
import type { PairedTrip, Place, ReachData } from "../engine/dataset";
import type { FootprintSummary } from "../engine/footprint";
import { select, summarizeTravelers } from "../engine/travelers";
import { kilograms, minutes, plural, signed } from "./format";

export function reachWords(
  reach: ReachData,
  budget: Budget,
  time: string,
  unit: string,
  changesTrains = true,
): string {
  const all = reach.origins.map((origin, index) => ({
    name: origin.name,
    ...summarizeAccess(reach, index, budget),
  }));
  const known = all.filter(({ comparable }) => comparable > 0);
  if (known.length === 0) {
    return "Nothing can be compared: no origin has a destination that is known in both runs.";
  }
  const within = `within ${budget} minutes of ${time}`;
  const scale = ({ lost, gained }: (typeof all)[number]) => lost + gained;
  const largest = known.reduce((best, row) => (scale(row) > scale(best) ? row : best));
  const origins = plural(known.length, "comparable origin");
  if (scale(largest) === 0) {
    if (!changesTrains) {
      return `This scenario changes no train, so nothing in reach changes. Checked for ${origins}.`;
    }
    return `No origin reaches more or fewer ${unit} ${within}. Checked for ${origins}: other ways are just as fast, or everything near by is reached anyway.`;
  }
  const { name, before = 0, after = 0, lost, gained } = largest;
  const changed = known.filter((row) => scale(row) > 0).length;
  return `From ${name}, ${before} ${unit} ${within} become ${after} (${lost} lost, ${gained} gained). That is the largest change among ${origins}; ${changed} of them ${changed === 1 ? "changes" : "change"}.`;
}

export function travelerWords(origins: readonly Place[], trips: readonly PairedTrip[]): string {
  const all = summarizeTravelers(trips);
  if (all.trips === 0) return "No sampled trip fits this selection.";
  const removed =
    all.removed > 0 ? ` The scenario takes out ${plural(all.removed, "more trip")}.` : "";
  if (all.completed + all.lost + all.gained === 0) {
    return all.removed > 0
      ? `Nothing to compare: the scenario takes out ${plural(all.removed, "trip")} of this selection.`
      : "No trip of this selection was completed in either run.";
  }
  const rows = origins.map(({ id, name }) => ({
    name,
    ...summarizeTravelers(select(trips, { originId: id })),
  }));
  const people = `${plural(all.people, "synthetic person", "synthetic people")} affected`;
  if (all.lost > 0) {
    const most = rows.reduce((best, row) => (row.lost > best.lost ? row : best));
    return `${plural(all.lost, "trip")} of ${plural(all.lossRate.denominator, "completed trip")} can no longer be made, most from ${most.name} (${most.lost}). ${people}.${removed}`;
  }
  const positive = all.delay?.positive ?? 0;
  if (positive === 0) {
    return `No trip is lost and none arrives later, out of ${plural(all.completed, "completed pair")}. ${people}.${removed}`;
  }
  const most = rows.reduce((best, row) =>
    (row.delay?.positive ?? 0) > (best.delay?.positive ?? 0) ? row : best,
  );
  return `No trip is lost. Later arrivals add up to ${minutes(positive)} minutes, most from ${most.name} (${minutes(most.delay?.positive ?? 0)}). ${people}.${removed}`;
}

export function footprintWords(summary: FootprintSummary): string {
  const pairs = `${formatCount(summary.quantifiedPairs)} of ${plural(summary.completedPairs, "completed pair")}`;
  if (!summary.total) {
    const { no_factor, no_distance, unknown_occupancy } = summary.gaps;
    const why = [
      no_factor > 0 && `${plural(no_factor, "leg")} without a factor`,
      no_distance > 0 && `${plural(no_distance, "leg")} without a distance`,
      unknown_occupancy > 0 && `${plural(unknown_occupancy, "leg")} without a known load`,
    ].filter((text) => text !== false);
    return summary.completedPairs === 0
      ? "Not available: no trip of this selection was completed in both runs."
      : `Not available: no pair is fully known${why.length > 0 ? ` (${why.join(", ")})` : ""}.`;
  }
  const { before, after, change } = summary.total;
  const direction = change > 0 ? "more" : change < 0 ? "less" : "no change";
  return `${kilograms(before)} kg CO₂e before, ${kilograms(after)} kg after: ${signed(change, kilograms)} kg (${direction}), for ${pairs}.`;
}
