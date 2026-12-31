/**
 * Travel emissions of the trips people really make in each run, leg by leg.
 *
 * Only completed pairs with every leg known in both runs reach the total. A trip that is lost would
 * otherwise look like a saving. All shares are worked out before anything is filtered.
 */
import type { EmissionFactor, EmissionRegister } from "../../../domain/contracts";
import type { Outcome, PairedTrip, TravelLeg } from "./dataset";

export type Gap = "no_factor" | "no_distance" | "unknown_occupancy";

export type LedgerLeg = {
  readonly label: string;
  readonly mode: string;
  /** Length of the segments with a path. Partial when `missing` is not 0. */
  readonly knownMetres: number;
  /** Segments without a path. */
  readonly missing: number;
  readonly factor?: EmissionFactor;
  /** This passenger's grams, or why there are none. */
  readonly grams?: number;
  readonly gap?: Gap;
};

export type LedgerTrip = {
  readonly trip: PairedTrip;
  readonly before: readonly LedgerLeg[];
  readonly after: readonly LedgerLeg[];
  /** Both sides in grams, only for completed pairs with every leg known. */
  readonly grams?: { readonly before: number; readonly after: number };
};

export type Ledger = {
  readonly trips: readonly LedgerTrip[];
  /** Grams of whole vehicles by run, every vehicle once on every segment. Never added to shares. */
  readonly vehicles: { readonly before: number; readonly after: number };
};

export function buildLedger(trips: readonly PairedTrip[], register: EmissionRegister): Ledger {
  const factors = new Map(
    register.factors
      .filter(({ boundary }) => boundary === register.boundary.id)
      .map((factor) => [factor.mode as string, factor]),
  );
  const vehicles = { before: 0, after: 0 };
  const seen = { before: new Set<string>(), after: new Set<string>() };
  const account = (run: "before" | "after", legs: readonly TravelLeg[]) =>
    legs.map((leg): LedgerLeg => {
      const factor = factors.get(leg.mode);
      if (factor?.basis === "vehicle_km") {
        for (const { id, metres } of leg.segments) {
          if (metres === undefined || seen[run].has(id)) continue;
          seen[run].add(id);
          vehicles[run] += (metres / 1000) * factor.gramsPerKm;
        }
      }
      return accountLeg(leg, factor);
    });
  return {
    trips: trips.map((trip) => {
      const before = account("before", trip.before);
      const after = account("after", trip.after);
      const [first, second] = [total(before), total(after)];
      return trip.outcome === "completed" && first !== undefined && second !== undefined
        ? { trip, before, after, grams: { before: first, after: second } }
        : { trip, before, after };
    }),
    vehicles,
  };
}

function accountLeg(leg: TravelLeg, factor: EmissionFactor | undefined): LedgerLeg {
  let knownMetres = 0;
  let missing = 0;
  let grams = 0;
  let empty = false;
  for (const { metres, occupants } of leg.segments) {
    if (metres === undefined) {
      missing++;
      continue;
    }
    knownMetres += metres;
    if (!factor) continue;
    const share = factor.basis === "passenger_km" ? 1 : occupants;
    if (share === undefined || share < 1) empty = true;
    else grams += ((metres / 1000) * factor.gramsPerKm) / share;
  }
  const base = { label: leg.label, mode: leg.mode, knownMetres, missing };
  if (!factor) return { ...base, gap: "no_factor" };
  if (missing > 0 || leg.segments.length === 0) return { ...base, factor, gap: "no_distance" };
  if (empty) return { ...base, factor, gap: "unknown_occupancy" };
  return { ...base, factor, grams };
}

/** A trip without legs has no footprint to state, which is not a footprint of zero. */
function total(legs: readonly LedgerLeg[]): number | undefined {
  let sum = 0;
  for (const { grams } of legs) {
    if (grams === undefined) return undefined;
    sum += grams;
  }
  return legs.length > 0 ? sum : undefined;
}

export type FootprintSummary = {
  readonly completedPairs: number;
  readonly quantifiedPairs: number;
  /** Grams of quantified pairs. Missing without any: unavailable, never zero. */
  readonly total?: { readonly before: number; readonly after: number; readonly change: number };
  /** Metres of quantified pairs. */
  readonly metres: { readonly before: number; readonly after: number };
  /** Legs of completed pairs in both runs, and why some have no grams. */
  readonly legs: number;
  readonly gaps: Readonly<Record<Gap, number>>;
  /** Grams known on completed pairs that are not quantified. For diagnosis, not a footprint. */
  readonly partial: { readonly before: number; readonly after: number };
  readonly outcomes: Readonly<Record<Outcome, number>>;
};

export function summarizeFootprint(trips: readonly LedgerTrip[]): FootprintSummary {
  const outcomes = { completed: 0, lost: 0, gained: 0, incomplete: 0, removed: 0, unresolved: 0 };
  const gaps: Record<Gap, number> = { no_factor: 0, no_distance: 0, unknown_occupancy: 0 };
  const sum = { before: 0, after: 0 };
  const metres = { before: 0, after: 0 };
  const partial = { before: 0, after: 0 };
  let quantifiedPairs = 0;
  let legs = 0;
  for (const entry of trips) {
    outcomes[entry.trip.outcome]++;
    if (entry.trip.outcome !== "completed") continue;
    if (entry.grams) quantifiedPairs++;
    for (const run of ["before", "after"] as const) {
      for (const leg of entry[run]) {
        legs++;
        if (leg.gap) gaps[leg.gap]++;
        if (entry.grams) metres[run] += leg.knownMetres;
        else partial[run] += leg.grams ?? 0;
      }
      if (entry.grams) sum[run] += entry.grams[run];
    }
  }
  return {
    completedPairs: outcomes.completed,
    quantifiedPairs,
    ...(quantifiedPairs > 0 ? { total: { ...sum, change: sum.after - sum.before } } : {}),
    metres,
    legs,
    gaps,
    partial,
    outcomes,
  };
}
