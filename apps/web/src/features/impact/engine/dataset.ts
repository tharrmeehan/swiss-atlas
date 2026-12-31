/**
 * What Regional impact compares: one experiment with its reach tables and its paired trips.
 *
 * The pilot and the fictional example both arrive in this shape, so they pass the same reducers.
 * Reach and trips stay apart on purpose. A search belongs to nobody, and a trip never becomes more
 * trips because there are many destinations.
 */
import type { EmissionRegister } from "../../../domain/contracts";

export type Place = {
  readonly id: string;
  readonly name: string;
  /** Missing for the fictional places of the example, which are on no map. */
  readonly center?: readonly [lon: number, lat: number];
};

/** One row per origin and one column per destination, in the order of the lists in `ReachData`. */
export type ReachTable = {
  /** Seconds from the requested departure to the earliest arrival, or `NEVER`. */
  readonly seconds: Int32Array;
  /** Every arrival within this many seconds would have been found. 0 when nothing is known. */
  readonly proven: Int32Array;
};

export type ReachData = {
  readonly origins: readonly Place[];
  /** The fixed inventory. The same in both runs, also where a scenario ends all service. */
  readonly destinations: readonly Place[];
  readonly before: ReachTable;
  readonly after: ReachTable;
};

export type Outcome = "completed" | "lost" | "gained" | "incomplete" | "removed" | "unresolved";

/** Part of a leg between two stops. The same id twice is the same vehicle on the same track. */
export type Segment = {
  readonly id: string;
  /** Length of the checked path. Missing where there is none. */
  readonly metres?: number;
  /** Verified number of people aboard. Only a factor per vehicle asks for it. */
  readonly occupants?: number;
};

export type TravelLeg = {
  readonly label: string;
  readonly mode: string;
  readonly segments: readonly Segment[];
};

export type PairedTrip = {
  readonly demandId: string;
  readonly person: string;
  /** Origin, mode and hour of the baseline. A scenario never moves a trip to another group. */
  readonly originId: string;
  readonly destination: string;
  readonly plannedMinute: number;
  readonly beforeMode: string;
  readonly afterMode: string;
  readonly outcome: Outcome;
  /** Anything about the trip differs, also when it arrives at the same time. */
  readonly changed: boolean;
  /** Instants of arrival. Missing without a completed trip. */
  readonly beforeArrival?: number;
  readonly afterArrival?: number;
  readonly before: readonly TravelLeg[];
  readonly after: readonly TravelLeg[];
};

export type Experiment = {
  readonly schemaVersion: "1.0";
  readonly kind: "pilot" | "example";
  readonly id: string;
  readonly scenarioId: string;
  readonly scenarioTitle: string;
  readonly baselineId: string;
  readonly region: string;
  readonly serviceDate: string;
  readonly timeZone: string;
  /** Requested departure of all searches, local time. */
  readonly departure: string;
  readonly seed: number;
  readonly plannerVersion: string;
  readonly profile: {
    readonly id: string;
    readonly label: string;
    readonly modes: readonly string[];
    readonly horizonSeconds: number;
    readonly minTransferSeconds: number;
    readonly maxTransfers: "unlimited" | number;
    readonly access: string;
  };
  /** Missing while no search has answered. */
  readonly inventory?: {
    readonly id: string;
    readonly label: string;
    readonly count: number;
    readonly rule: string;
  };
  readonly factorIds: readonly string[];
  readonly boundary: string;
  readonly sources: readonly { readonly id: string; readonly version: string }[];
};

/** Whether trips can be joined at all. A trip listed twice would count twice everywhere. */
export function checkTrips(trips: readonly PairedTrip[], origins: readonly Place[]): void {
  const known = new Set(origins.map(({ id }) => id));
  const seen = new Set<string>();
  for (const trip of trips) {
    const fail = (why: string) => new Error(`Trip ${trip.demandId} ${why}`);
    if (seen.has(trip.demandId)) throw fail("is listed twice");
    seen.add(trip.demandId);
    if (!known.has(trip.originId)) throw fail(`starts at unknown place ${trip.originId}`);
    const [before, after] = [trip.beforeArrival !== undefined, trip.afterArrival !== undefined];
    const wanted = {
      completed: before && after,
      lost: before && !after,
      gained: !before && after,
      incomplete: !before && !after,
      // Whoever stays at home, or whose search stopped, may have had a trip before.
      removed: !after,
      unresolved: !after,
    }[trip.outcome];
    if (!wanted) throw fail(`has arrivals that contradict the outcome “${trip.outcome}”`);
  }
}

/** Tables of the wrong size would silently shift every destination. */
export function checkReach(reach: ReachData): void {
  const cells = reach.origins.length * reach.destinations.length;
  for (const table of [reach.before, reach.after]) {
    if (table.seconds.length !== cells || table.proven.length !== cells) {
      throw new Error("A reach table does not fit its origins and destinations");
    }
  }
  for (const places of [reach.origins, reach.destinations]) {
    if (new Set(places.map(({ id }) => id)).size !== places.length) {
      throw new Error("A place of the reach tables is listed twice");
    }
  }
}

export type ImpactDataset = {
  readonly experiment: Experiment;
  readonly reach: ReachData;
  readonly trips: readonly PairedTrip[];
  readonly register: EmissionRegister;
};
