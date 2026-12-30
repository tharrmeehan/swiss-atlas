/**
 * Freezes the Scenario Lab baseline for the Baden–Mägenwil–Zürich rail pilot corridor.
 *
 * Pure engine module: reads immutable `Timetable` and `PopulationRecords` without modifying either.
 */
import type { Timetable } from "../../mobility/data/timetable";
import type { ServiceCalendar } from "../../mobility/engine/time";
import { WEIGHT_UNIT, type PopulationRecords } from "../../population/data/records";
import { PILOT_VALID_EDGE_KEYS } from "./pilotRoads";
import { PLANNER_VERSION, type BaselineContext } from "./schema";
import {
  buildPilotStopIndex,
  DEFAULT_EARLIEST_OFFSET_S,
  DEFAULT_LATEST_OFFSET_S,
  DEFAULT_MIN_TRANSFER_S,
  DEFAULT_WALK_ACCESS_S,
  DEFAULT_WALK_EGRESS_S,
  searchConnections,
  type IndexedTrip,
  type PilotStopIndex,
  type RejectedCandidate,
  type SolverCoverage,
  type TransitItinerary,
} from "./transit";

export const PILOT_SCOPE = "baden-maegenwil-zurich-rail-v1";
export const SECOND_PILOT_SCOPE = "bern-thun-olten-rail-v1";
export const PILOT_DEFAULT_DATE = "2027-01-13";
export const PILOT_DEFAULT_SEED = 20241231;

export type PilotCommune = {
  readonly bfs: number;
  readonly name: string;
  readonly stopNumber: number;
  readonly stopName: string;
};

export type PilotCorridorPreset = {
  readonly scope: string;
  readonly label: string;
  readonly communes: readonly PilotCommune[];
  readonly interchangeStops: readonly number[];
};

/** Communes in the Baden–Mägenwil–Zürich pilot corridor mapped to their main rail station. */
export const PILOT_COMMUNES: readonly PilotCommune[] = [
  { bfs: 4021, name: "Baden", stopNumber: 8503504, stopName: "Baden" },
  { bfs: 4034, name: "Mägenwil", stopNumber: 8502106, stopName: "Mägenwil" },
  { bfs: 4045, name: "Wettingen", stopNumber: 8503505, stopName: "Wettingen" },
  { bfs: 4095, name: "Brugg", stopNumber: 8500309, stopName: "Brugg AG" },
  { bfs: 4201, name: "Lenzburg", stopNumber: 8502119, stopName: "Lenzburg" },
  { bfs: 4001, name: "Aarau", stopNumber: 8502113, stopName: "Aarau" },
  { bfs: 261, name: "Zürich", stopNumber: 8503000, stopName: "Zürich HB" },
];

/** Extra corridor stations allowed as 1-transfer interchange hubs. */
export const PILOT_INTERCHANGE_STOPS: readonly number[] = [
  8516219, // Mellingen Heitersberg
  8503508, // Killwangen-Spreitenbach
  8503503, // Dietikon
  8502105, // Othmarsingen
  8503502, // Schlieren
];

/** Second pilot corridor (P1): Bern – Thun – Olten rail axis. */
export const SECOND_PILOT_COMMUNES: readonly PilotCommune[] = [
  { bfs: 351, name: "Bern", stopNumber: 8507000, stopName: "Bern" },
  { bfs: 942, name: "Thun", stopNumber: 8507100, stopName: "Thun" },
  { bfs: 616, name: "Münsingen", stopNumber: 8507006, stopName: "Münsingen" },
  { bfs: 404, name: "Burgdorf", stopNumber: 8508005, stopName: "Burgdorf" },
  { bfs: 329, name: "Langenthal", stopNumber: 8508100, stopName: "Langenthal" },
  { bfs: 2581, name: "Olten", stopNumber: 8500218, stopName: "Olten" },
];

export const SECOND_PILOT_INTERCHANGE_STOPS: readonly number[] = [
  8516161, // Bern Wankdorf
  8507009, // Ostermundigen
  8507008, // Gümligen
  8508008, // Herzogenbuchsee
];

export const PILOT_CORRIDORS: readonly PilotCorridorPreset[] = [
  {
    scope: PILOT_SCOPE,
    label: "Baden – Mägenwil – Zürich",
    communes: PILOT_COMMUNES,
    interchangeStops: PILOT_INTERCHANGE_STOPS,
  },
  {
    scope: SECOND_PILOT_SCOPE,
    label: "Bern – Thun – Olten",
    communes: SECOND_PILOT_COMMUNES,
    interchangeStops: SECOND_PILOT_INTERCHANGE_STOPS,
  },
];

export type PilotDemand = {
  readonly demandId: string;
  readonly person: number;
  readonly sampledRow: number;
  readonly tripIndex: number;
  readonly purpose: number;
  readonly weight: number;
  readonly originBfs: number;
  readonly originName: string;
  readonly originStop: number;
  readonly destinationBfs: number;
  readonly destinationName: string;
  readonly destinationStop: number;
  readonly plannedDepartureMin: number;
  readonly plannedArrivalMin: number;
  readonly plannedDepartureMs: number;
  readonly plannedArrivalMs: number;
  /** Latest acceptable arrival in advance-notice search (null = no hard cutoff). */
  readonly latestArrivalMs: number | null;
};

export type BaselineAssignment = {
  readonly demand: PilotDemand;
  readonly itinerary: TransitItinerary | null;
  readonly rejected: readonly RejectedCandidate[];
  readonly coverage: SolverCoverage;
};

export type BaselineServiceSummary = {
  readonly trip: number;
  readonly day: number;
  readonly tripInstanceId: string;
  readonly routeName: string;
  readonly category: string;
  readonly routeId: string;
  readonly agency: string;
  readonly headsign: string;
  readonly trainNumber: number | null;
  readonly firstBoardMs: number;
  readonly firstBoardStopName: string;
  readonly riders: number;
  readonly weightedRiders: number;
  readonly samplePairs: readonly string[];
};

export type PilotBaseline = {
  readonly baselineId: string;
  readonly scope: string;
  readonly serviceDate: string;
  readonly serviceDay: number;
  readonly feedVersion: string;
  readonly populationBuildId: string;
  readonly context: BaselineContext;
  readonly index: PilotStopIndex;
  readonly demands: readonly PilotDemand[];
  readonly assignments: readonly BaselineAssignment[];
  readonly services: readonly BaselineServiceSummary[];
  /** Suggested guided preset departure (a morning peak service with multiple assigned riders). */
  readonly suggestedService: BaselineServiceSummary | null;
  readonly buildMs: number;
};

export type PilotBuildOptions = {
  readonly communes?: readonly PilotCommune[];
  readonly interchangeStops?: readonly number[];
  readonly scope?: string;
  readonly firstDate: string;
  readonly lastDate: string;
};

/**
 * Extracts and freezes the pilot cohort and its baseline rail itineraries for one service date.
 */
export function buildPilotBaseline(
  timetable: Timetable,
  calendar: ServiceCalendar,
  records: PopulationRecords,
  feedVersion: string,
  serviceDate: string,
  options: PilotBuildOptions,
): PilotBaseline {
  const started = performance.now();
  const communes = options.communes ?? PILOT_COMMUNES;
  const interchange = options.interchangeStops ?? PILOT_INTERCHANGE_STOPS;
  const scope = options.scope ?? PILOT_SCOPE;

  const stopSet = new Set<number>([...communes.map((c) => c.stopNumber), ...interchange]);
  const index = buildPilotStopIndex(timetable, calendar, feedVersion, serviceDate, stopSet);
  const communeByBfs = new Map(communes.map((c) => [c.bfs, c]));

  const zoneToCommune = new Map<number, PilotCommune>();
  for (let zone = 0; zone < records.communes; zone++) {
    const bfs = records.zone.number[zone]!;
    const found = communeByBfs.get(bfs);
    if (found) zoneToCommune.set(zone, found);
  }

  const midnightMs = index.serviceDay >= 0 ? calendar.midnight(index.serviceDay) : 0;
  const demands: PilotDemand[] = [];

  for (let hh = 0; hh < records.household.count; hh++) {
    const firstPerson = records.household.firstPerson[hh]!;
    const endPerson = records.household.firstPerson[hh + 1]!;
    const fullBase = records.household.number[hh]!;

    for (let row = firstPerson; row < endPerson; row++) {
      const person = fullBase + (row - firstPerson);
      const weight = records.person.weight[row]! / WEIGHT_UNIT;
      const firstTrip = records.person.firstTrip[row]!;
      const endTrip = records.person.firstTrip[row + 1]!;

      for (let t = firstTrip; t < endTrip; t++) {
        const originZone = records.trip.origin[t]!;
        const destZone = records.trip.destination[t]!;
        const origin = zoneToCommune.get(originZone);
        const dest = zoneToCommune.get(destZone);
        const tripIndex = t - firstTrip;

        if (origin && dest && origin.bfs !== dest.bfs) {
          const depMin = records.trip.departure[t]!;
          const durMin = records.trip.minutes[t]!;
          const arrMin = depMin + durMin;
          const nextDepMin = t + 1 < endTrip ? records.trip.departure[t + 1]! : null;
          // Do not allow an alternative to overlap the person's next planned departure.
          const latestArrivalMs = nextDepMin !== null ? midnightMs + nextDepMin * 60_000 : null;

          demands.push({
            demandId: `${records.buildId}:${person}:${tripIndex}`,
            person,
            sampledRow: row,
            tripIndex,
            purpose: records.trip.purpose[t]!,
            weight,
            originBfs: origin.bfs,
            originName: origin.name,
            originStop: origin.stopNumber,
            destinationBfs: dest.bfs,
            destinationName: dest.name,
            destinationStop: dest.stopNumber,
            plannedDepartureMin: depMin,
            plannedArrivalMin: arrMin,
            plannedDepartureMs: midnightMs + depMin * 60_000,
            plannedArrivalMs: midnightMs + arrMin * 60_000,
            latestArrivalMs,
          });
        }
      }
    }
  }

  // Deterministic ordering by demandId so every run processes cohorts identically.
  demands.sort((a, b) => a.person - b.person || a.tripIndex - b.tripIndex);

  const assignments: BaselineAssignment[] = [];
  const serviceBuckets = new Map<
    string,
    {
      trip: IndexedTrip;
      firstBoardMs: number;
      firstBoardStopName: string;
      riders: number;
      weightedRiders: number;
      pairs: Set<string>;
    }
  >();

  for (const demand of demands) {
    const result = searchConnections(index, {
      originStop: demand.originStop,
      destinationStop: demand.destinationStop,
      plannedDepartureMs: demand.plannedDepartureMs,
      earliestDepartureMs: demand.plannedDepartureMs + DEFAULT_EARLIEST_OFFSET_S * 1000,
      latestDepartureMs: demand.plannedDepartureMs + DEFAULT_LATEST_OFFSET_S * 1000,
      latestArrivalMs: demand.latestArrivalMs,
      minTransferSeconds: DEFAULT_MIN_TRANSFER_S,
      walkAccessSeconds: DEFAULT_WALK_ACCESS_S,
      walkEgressSeconds: DEFAULT_WALK_EGRESS_S,
    });

    assignments.push({
      demand,
      itinerary: result.best,
      rejected: result.rejected,
      coverage: result.coverage,
    });

    if (result.best) {
      for (const leg of result.best.legs) {
        const indexed = index.byInstanceId.get(leg.tripInstanceId);
        if (!indexed) continue;
        let bucket = serviceBuckets.get(leg.tripInstanceId);
        if (!bucket) {
          bucket = {
            trip: indexed,
            firstBoardMs: leg.departureMs,
            firstBoardStopName: leg.boardStopName,
            riders: 0,
            weightedRiders: 0,
            pairs: new Set(),
          };
          serviceBuckets.set(leg.tripInstanceId, bucket);
        }
        if (leg.departureMs < bucket.firstBoardMs) {
          bucket.firstBoardMs = leg.departureMs;
          bucket.firstBoardStopName = leg.boardStopName;
        }
        bucket.riders += 1;
        bucket.weightedRiders += demand.weight;
        bucket.pairs.add(`${demand.originName} → ${demand.destinationName}`);
      }
    }
  }

  const services: BaselineServiceSummary[] = [...serviceBuckets.values()]
    .map((bucket) => ({
      trip: bucket.trip.trip,
      day: bucket.trip.day,
      tripInstanceId: bucket.trip.tripInstanceId,
      routeName: bucket.trip.route.name,
      category: bucket.trip.route.category,
      routeId: bucket.trip.route.id,
      agency: bucket.trip.agency,
      headsign: bucket.trip.headsign,
      trainNumber: bucket.trip.trainNumber,
      firstBoardMs: bucket.firstBoardMs,
      firstBoardStopName: bucket.firstBoardStopName,
      riders: bucket.riders,
      weightedRiders: Math.round(bucket.weightedRiders),
      samplePairs: [...bucket.pairs].sort().slice(0, 4),
    }))
    .sort((a, b) => b.riders - a.riders || a.firstBoardMs - b.firstBoardMs || a.trip - b.trip);

  // Prefer a morning peak departure (06:30–09:00) with strong ridership for the guided walkthrough.
  const morningStart = midnightMs + 390 * 60_000;
  const morningEnd = midnightMs + 540 * 60_000;
  const suggestedService =
    services.find((s) => s.firstBoardMs >= morningStart && s.firstBoardMs <= morningEnd) ??
    services[0] ??
    null;

  const baselineId = `${feedVersion}:${records.buildId}:${scope}`;
  const validTripInstanceIds = new Set(index.byInstanceId.keys());
  const context: BaselineContext = {
    baselineId,
    feedVersion,
    populationBuildId: records.buildId,
    pilotScope: scope,
    firstDate: options.firstDate,
    lastDate: options.lastDate,
    plannerVersion: PLANNER_VERSION,
    validTripInstanceIds,
    validEdgeKeys: PILOT_VALID_EDGE_KEYS,
  };

  return {
    baselineId,
    scope,
    serviceDate,
    serviceDay: index.serviceDay,
    feedVersion,
    populationBuildId: records.buildId,
    context,
    index,
    demands,
    assignments,
    services,
    suggestedService,
    buildMs: Math.round(performance.now() - started),
  };
}
