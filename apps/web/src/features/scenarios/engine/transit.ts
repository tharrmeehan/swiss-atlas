/**
 * Deterministic direct and 1-transfer transit connection search over an immutable Timetable.
 *
 * Pure engine module: no React, no MapLibre. Reuses `publishedMinutes` and `closedAt` from the
 * mobility engine so departure boards, playback and Scenario Lab agree to the minute.
 */
import {
  NO_ALIGHTING,
  NO_BOARDING,
  type Route,
  type Timetable,
} from "../../mobility/data/timetable";
import { closedAt, publishedMinutes } from "../../mobility/engine/journey";
import type { ServiceCalendar } from "../../mobility/engine/time";
import { formatTripInstanceId } from "./schema";

export const DEFAULT_MIN_TRANSFER_S = 240;
export const DEFAULT_WALK_ACCESS_S = 300;
export const DEFAULT_WALK_EGRESS_S = 300;
/** Advance-notice departure search window around planned departure. */
export const DEFAULT_EARLIEST_OFFSET_S = -10 * 60;
export const DEFAULT_LATEST_OFFSET_S = 90 * 60;

export type IndexedCall = {
  readonly position: number;
  readonly stop: number;
  readonly stopNumber: number;
  readonly stopName: string;
  readonly platform: string;
  readonly arrivalMs: number;
  readonly departureMs: number;
  readonly boarding: boolean;
  readonly alighting: boolean;
};

export type IndexedTrip = {
  readonly trip: number;
  readonly day: number;
  readonly serviceDate: string;
  readonly tripInstanceId: string;
  readonly route: Route;
  readonly agency: string;
  readonly headsign: string;
  readonly trainNumber: number | null;
  readonly hypothetical?: boolean;
  readonly calls: readonly IndexedCall[];
};

export type PilotStopIndex = {
  readonly feedVersion: string;
  readonly serviceDate: string;
  readonly serviceDay: number;
  readonly stopNumbers: ReadonlySet<number>;
  readonly trips: readonly IndexedTrip[];
  readonly byInstanceId: ReadonlyMap<string, IndexedTrip>;
  readonly byStop: ReadonlyMap<number, readonly { trip: IndexedTrip; callIndex: number }[]>;
};

export type TransitLeg = {
  readonly trip: number;
  readonly day: number;
  readonly tripInstanceId: string;
  readonly route: Route;
  readonly agency: string;
  readonly headsign: string;
  readonly trainNumber: number | null;
  readonly hypothetical?: boolean;
  readonly boardPosition: number;
  readonly alightPosition: number;
  readonly boardStopNumber: number;
  readonly boardStopName: string;
  readonly boardPlatform: string;
  readonly alightStopNumber: number;
  readonly alightStopName: string;
  readonly alightPlatform: string;
  readonly departureMs: number;
  readonly arrivalMs: number;
};

export type TransitItinerary = {
  readonly key: string;
  readonly legs: readonly TransitLeg[];
  readonly transfers: number;
  /** Door-to-door start (including access walk). */
  readonly startMs: number;
  /** Door-to-door arrival (including egress walk). */
  readonly arrivalMs: number;
  /** Total elapsed time from door-to-door start to arrival, in seconds. */
  readonly elapsedSeconds: number;
  /** Waiting before first boarding + transfer wait, in seconds. */
  readonly waitSeconds: number;
  readonly walkSeconds: number;
  readonly rideSeconds: number;
  /** Minimum transfer slack in seconds (transfer wait - minTransfer), or null for direct trips. */
  readonly transferMarginSeconds: number | null;
};

export type TripDelaySpec = {
  readonly fromStopSequence: number;
  readonly delaySeconds: number;
};

export type HypotheticalTripSpec = {
  readonly templateTripInstanceId: string;
  readonly newTripInstanceId: string;
  readonly departureShiftSeconds: number;
  readonly label?: string | undefined;
};

export type DeparturePolicy = "advance_retime" | "fixed_home_departure";

export type RejectionReason =
  | "canceled"
  | "missed_transfer"
  | "after_cutoff"
  | "no_boarding"
  | "no_alighting"
  | "outside_horizon";

export type RejectedCandidate = {
  readonly key: string;
  readonly label: string;
  readonly tripInstanceIds: readonly string[];
  readonly departureMs: number;
  readonly arrivalMs: number | null;
  readonly reason: RejectionReason;
  readonly detail: string;
  readonly transferGapSeconds?: number;
  readonly requiredTransferSeconds?: number;
};

export type ConnectionRequest = {
  readonly originStop: number;
  readonly destinationStop: number;
  readonly plannedDepartureMs: number;
  readonly earliestDepartureMs: number;
  readonly latestDepartureMs: number;
  readonly latestArrivalMs?: number | null;
  readonly minTransferSeconds?: number;
  readonly walkAccessSeconds?: number;
  readonly walkEgressSeconds?: number;
  readonly departurePolicy?: DeparturePolicy;
  /** Optional cap on evaluated candidates; triggers `bounded_alternatives` coverage if hit. */
  readonly maxCandidates?: number | null;
};

export type SolverCoverage = "exhaustive_within_horizon" | "bounded_alternatives";

export type ConnectionSearchResult = {
  readonly best: TransitItinerary | null;
  readonly alternatives: readonly TransitItinerary[];
  readonly rejected: readonly RejectedCandidate[];
  readonly coverage: SolverCoverage;
  readonly horizonMinutes: number;
  readonly evaluatedCandidates: number;
};

/**
 * Indexes every running trip on `serviceDay` that serves at least two stops in `stopNumbers`
 * (or connects a pilot stop to an interchange hub). Runs once per baseline freeze.
 */
export function buildPilotStopIndex(
  timetable: Timetable,
  calendar: ServiceCalendar,
  feedVersion: string,
  serviceDate: string,
  stopNumbers: ReadonlySet<number>,
): PilotStopIndex {
  const serviceDay = calendar.dayIndex(serviceDate) ?? -1;
  const trips: IndexedTrip[] = [];
  const byInstanceId = new Map<string, IndexedTrip>();
  const byStop = new Map<number, { trip: IndexedTrip; callIndex: number }[]>();

  if (serviceDay < 0 || serviceDay >= calendar.dayCount) {
    return { feedVersion, serviceDate, serviceDay, stopNumbers, trips, byInstanceId, byStop };
  }

  const { trips: tTrips, journeys, patterns, stops, routes, agencies, mode } = timetable;
  for (let trip = 0; trip < tTrips.count; trip++) {
    if (!timetable.runsOn(trip, serviceDay)) continue;
    const journey = tTrips.journey[trip]!;
    const route = routes[journeys.route[journey]!]!;
    if (route.onRequest) continue;

    const pattern = journeys.pattern[journey]!;
    const first = patterns.first[pattern]!;
    const length = patterns.first[pattern + 1]! - first;

    // Quick scan to keep only trips touching at least 2 pilot/interchange stops.
    let hits = 0;
    for (let pos = 0; pos < length; pos++) {
      if (stopNumbers.has(stops.number[patterns.stop[first + pos]!]!)) {
        hits++;
        if (hits >= 2) break;
      }
    }
    if (hits < 2) continue;

    const calls: IndexedCall[] = [];
    for (let pos = 0; pos < length; pos++) {
      const stop = patterns.stop[first + pos]!;
      const stopNumber = stops.number[stop]!;
      if (!stopNumbers.has(stopNumber)) continue;
      const [arrivalMs, departureMs] = publishedMinutes(timetable, calendar, trip, serviceDay, pos);
      const closed = closedAt(timetable, trip, pos);
      calls.push({
        position: pos,
        stop,
        stopNumber,
        stopName: stops.name(stop),
        platform: stops.platform(stop),
        arrivalMs,
        departureMs,
        boarding: (closed & NO_BOARDING) === 0,
        alighting: (closed & NO_ALIGHTING) === 0,
      });
    }
    if (calls.length < 2) continue;

    const tripInstanceId = formatTripInstanceId(feedVersion, mode, trip, serviceDate);
    const indexed: IndexedTrip = {
      trip,
      day: serviceDay,
      serviceDate,
      tripInstanceId,
      route,
      agency: agencies[route.agency]!,
      headsign: journeys.headsign(journey),
      trainNumber: tTrips.number?.[trip] || null,
      calls,
    };
    trips.push(indexed);
    byInstanceId.set(tripInstanceId, indexed);
    for (let i = 0; i < calls.length; i++) {
      const num = calls[i]!.stopNumber;
      let list = byStop.get(num);
      if (!list) {
        list = [];
        byStop.set(num, list);
      }
      list.push({ trip: indexed, callIndex: i });
    }
  }

  for (const list of byStop.values()) {
    list.sort(
      (a, b) =>
        a.trip.calls[a.callIndex]!.departureMs - b.trip.calls[b.callIndex]!.departureMs ||
        a.trip.trip - b.trip.trip,
    );
  }

  return { feedVersion, serviceDate, serviceDay, stopNumbers, trips, byInstanceId, byStop };
}

/**
 * Applies a delay or intermediate departure hold to one trip's stop calls without mutating inputs.
 *
 * - `fromStopSequence === 0`: shifts the entire trip uniformly (arrival & departure at every call).
 * - `fromStopSequence > 0`: preserves arrival at `position === fromStopSequence`, extends its
 *   dwell by shifting its departure, and shifts all downstream calls (`position > fromStopSequence`).
 *
 * Matches by stop sequence (`position`), so repeated stop IDs on loop routes are handled accurately.
 * Throws if the resulting schedule violates non-decreasing stop times.
 */
export function applyDelayToCalls(
  calls: readonly IndexedCall[],
  spec: TripDelaySpec,
): readonly IndexedCall[] {
  const delayMs = spec.delaySeconds * 1000;
  if (delayMs === 0) return calls;
  const shifted: IndexedCall[] = calls.map((call) => {
    if (spec.fromStopSequence === 0) {
      return {
        ...call,
        arrivalMs: call.arrivalMs + delayMs,
        departureMs: call.departureMs + delayMs,
      };
    }
    if (call.position < spec.fromStopSequence) return call;
    if (call.position === spec.fromStopSequence) {
      return {
        ...call,
        departureMs: call.departureMs + delayMs,
      };
    }
    return {
      ...call,
      arrivalMs: call.arrivalMs + delayMs,
      departureMs: call.departureMs + delayMs,
    };
  });

  for (let i = 0; i < shifted.length; i++) {
    const curr = shifted[i]!;
    if (curr.departureMs < curr.arrivalMs) {
      throw new Error(`Non-decreasing stop time violated at stop sequence ${curr.position}`);
    }
    if (i > 0 && curr.arrivalMs < shifted[i - 1]!.departureMs) {
      throw new Error(
        `Non-decreasing travel time violated between stop sequences ${shifted[i - 1]!.position} and ${curr.position}`,
      );
    }
  }
  return shifted;
}

/**
 * Produces a scenario-local supply index with delayed trips and explicitly hypothetical extra
 * departures applied (copy-on-write: untouched trips and stops share references with the
 * immutable baseline index).
 */
export function applyTransitSupplyEdits(
  index: PilotStopIndex,
  delays: ReadonlyMap<string, TripDelaySpec>,
  additions: readonly HypotheticalTripSpec[] = [],
): PilotStopIndex {
  if (delays.size === 0 && additions.length === 0) return index;

  const replacedTrips = new Map<string, IndexedTrip>();
  const addedTrips: IndexedTrip[] = [];
  const affectedStops = new Set<number>();

  for (const [tripInstanceId, spec] of delays) {
    const original = index.byInstanceId.get(tripInstanceId);
    if (!original) continue;
    const calls = applyDelayToCalls(original.calls, spec);
    replacedTrips.set(tripInstanceId, { ...original, calls });
    for (const call of calls) affectedStops.add(call.stopNumber);
  }

  for (const add of additions) {
    const template = index.byInstanceId.get(add.templateTripInstanceId);
    if (!template) continue;
    const calls = applyDelayToCalls(template.calls, {
      fromStopSequence: 0,
      delaySeconds: add.departureShiftSeconds,
    });
    const extra: IndexedTrip = {
      ...template,
      tripInstanceId: add.newTripInstanceId,
      headsign: add.label ? `${template.headsign} (${add.label})` : `${template.headsign} (extra)`,
      trainNumber: null,
      hypothetical: true,
      calls,
    };
    addedTrips.push(extra);
    for (const call of calls) affectedStops.add(call.stopNumber);
  }

  if (replacedTrips.size === 0 && addedTrips.length === 0) return index;

  const trips = [
    ...index.trips.map((t) => replacedTrips.get(t.tripInstanceId) ?? t),
    ...addedTrips,
  ];
  const byInstanceId = new Map(index.byInstanceId);
  for (const [id, updated] of replacedTrips) byInstanceId.set(id, updated);
  for (const extra of addedTrips) byInstanceId.set(extra.tripInstanceId, extra);

  const byStop = new Map(index.byStop);
  for (const stopNum of affectedStops) {
    const prev = index.byStop.get(stopNum) ?? [];
    const next = prev.map((entry) => {
      const updated = replacedTrips.get(entry.trip.tripInstanceId);
      return updated ? { trip: updated, callIndex: entry.callIndex } : entry;
    });
    for (const extra of addedTrips) {
      extra.calls.forEach((call, callIndex) => {
        if (call.stopNumber === stopNum) next.push({ trip: extra, callIndex });
      });
    }
    next.sort(
      (a, b) =>
        a.trip.calls[a.callIndex]!.departureMs - b.trip.calls[b.callIndex]!.departureMs ||
        a.trip.trip - b.trip.trip ||
        a.trip.tripInstanceId.localeCompare(b.trip.tripInstanceId),
    );
    byStop.set(stopNum, next);
  }

  return {
    ...index,
    trips,
    byInstanceId,
    byStop,
  };
}

/**
 * Finds all feasible direct and 1-transfer connections within the request's departure window,
 * ranking them deterministically and recording rejected candidates with explicit reasons.
 */
export function searchConnections(
  index: PilotStopIndex,
  request: ConnectionRequest,
  canceledTripIds: ReadonlySet<string> = EMPTY_SET,
): ConnectionSearchResult {
  const minTransferS = request.minTransferSeconds ?? DEFAULT_MIN_TRANSFER_S;
  const walkAccessS = request.walkAccessSeconds ?? DEFAULT_WALK_ACCESS_S;
  const walkEgressS = request.walkEgressSeconds ?? DEFAULT_WALK_EGRESS_S;
  const departurePolicy = request.departurePolicy ?? "advance_retime";
  const maxCandidates = request.maxCandidates ?? null;
  const minTransferMs = minTransferS * 1000;
  const walkAccessMs = walkAccessS * 1000;
  const walkEgressMs = walkEgressS * 1000;
  const horizonMinutes = Math.round(
    (request.latestDepartureMs - request.earliestDepartureMs) / 60_000,
  );

  const feasible: TransitItinerary[] = [];
  const rejected: RejectedCandidate[] = [];
  const seenKeys = new Set<string>();
  let evaluatedCandidates = 0;
  let truncated = false;

  const originCalls = index.byStop.get(request.originStop) ?? [];
  const minBoardMs = request.earliestDepartureMs + walkAccessMs;
  const maxBoardMs = request.latestDepartureMs + walkAccessMs;
  const startIdx = lowerBound(originCalls, minBoardMs);

  search: for (let o = startIdx; o < originCalls.length; o++) {
    const { trip: firstTrip, callIndex: boardIdx } = originCalls[o]!;
    const board = firstTrip.calls[boardIdx]!;
    if (board.departureMs > maxBoardMs) break;

    if (!board.boarding) continue;

    const firstCanceled = canceledTripIds.has(firstTrip.tripInstanceId);

    // 1. Direct connections
    for (let alightIdx = boardIdx + 1; alightIdx < firstTrip.calls.length; alightIdx++) {
      const alight = firstTrip.calls[alightIdx]!;
      if (alight.stopNumber !== request.destinationStop) continue;
      if (!alight.alighting) continue;

      const leg = makeLeg(firstTrip, board, alight);
      const arrivalMs = leg.arrivalMs + walkEgressMs;
      const key = leg.tripInstanceId;
      if (seenKeys.has(key)) continue;
      if (maxCandidates !== null && evaluatedCandidates >= maxCandidates) {
        truncated = true;
        break search;
      }
      evaluatedCandidates += 1;
      seenKeys.add(key);

      if (firstCanceled) {
        rejected.push({
          key,
          label: legLabel(leg),
          tripInstanceIds: [leg.tripInstanceId],
          departureMs: leg.departureMs,
          arrivalMs,
          reason: "canceled",
          detail: `${leg.route.name} (${formatHHMM(leg.departureMs)} from ${leg.boardStopName}) is canceled in this scenario`,
        });
        continue;
      }

      if (request.latestArrivalMs != null && arrivalMs > request.latestArrivalMs) {
        rejected.push({
          key,
          label: legLabel(leg),
          tripInstanceIds: [leg.tripInstanceId],
          departureMs: leg.departureMs,
          arrivalMs,
          reason: "after_cutoff",
          detail: `Arrives at ${formatHHMM(arrivalMs)}, after cutoff ${formatHHMM(request.latestArrivalMs)}`,
        });
        continue;
      }

      feasible.push(
        buildItinerary(
          [leg],
          request.plannedDepartureMs,
          walkAccessS,
          walkEgressS,
          null,
          departurePolicy,
        ),
      );
    }

    // 2. 1-transfer connections via intermediate corridor stops
    for (let hubIdx = boardIdx + 1; hubIdx < firstTrip.calls.length; hubIdx++) {
      const hubAlight = firstTrip.calls[hubIdx]!;
      if (hubAlight.stopNumber === request.originStop) continue;
      if (hubAlight.stopNumber === request.destinationStop) continue;
      if (!hubAlight.alighting) continue;

      const secondCalls = index.byStop.get(hubAlight.stopNumber) ?? [];
      const earliestSecond = hubAlight.arrivalMs + minTransferMs;
      const maxSecondWait = hubAlight.arrivalMs + 45 * 60_000;
      const sStart = lowerBound(secondCalls, hubAlight.arrivalMs);

      for (let s = sStart; s < secondCalls.length; s++) {
        const { trip: secondTrip, callIndex: sBoardIdx } = secondCalls[s]!;
        if (secondTrip.tripInstanceId === firstTrip.tripInstanceId) continue;
        const sBoard = secondTrip.calls[sBoardIdx]!;
        if (sBoard.departureMs > maxSecondWait) break;
        if (!sBoard.boarding) continue;

        let destIdx = -1;
        for (let k = sBoardIdx + 1; k < secondTrip.calls.length; k++) {
          const candidate = secondTrip.calls[k]!;
          if (candidate.stopNumber === request.destinationStop && candidate.alighting) {
            destIdx = k;
            break;
          }
        }
        if (destIdx < 0) continue;

        const leg1 = makeLeg(firstTrip, board, hubAlight);
        const leg2 = makeLeg(secondTrip, sBoard, secondTrip.calls[destIdx]!);
        const key = `${leg1.tripInstanceId}>${leg2.tripInstanceId}`;
        if (seenKeys.has(key)) continue;
        if (maxCandidates !== null && evaluatedCandidates >= maxCandidates) {
          truncated = true;
          break search;
        }
        evaluatedCandidates += 1;
        seenKeys.add(key);

        const arrivalMs = leg2.arrivalMs + walkEgressMs;
        const secondCanceled = canceledTripIds.has(secondTrip.tripInstanceId);

        if (firstCanceled || secondCanceled) {
          const which = firstCanceled ? leg1 : leg2;
          rejected.push({
            key,
            label: `${legLabel(leg1)} → ${legLabel(leg2)}`,
            tripInstanceIds: [leg1.tripInstanceId, leg2.tripInstanceId],
            departureMs: leg1.departureMs,
            arrivalMs,
            reason: "canceled",
            detail: `${which.route.name} (${formatHHMM(which.departureMs)} from ${which.boardStopName}) is canceled in this scenario`,
          });
          continue;
        }

        if (sBoard.departureMs < earliestSecond) {
          const gapS = Math.round((sBoard.departureMs - hubAlight.arrivalMs) / 1000);
          rejected.push({
            key,
            label: `${legLabel(leg1)} → ${legLabel(leg2)}`,
            tripInstanceIds: [leg1.tripInstanceId, leg2.tripInstanceId],
            departureMs: leg1.departureMs,
            arrivalMs,
            reason: "missed_transfer",
            detail: `Only ${gapS} s at ${hubAlight.stopName} (needs ${minTransferS} s minimum interchange)`,
            transferGapSeconds: gapS,
            requiredTransferSeconds: minTransferS,
          });
          continue;
        }

        if (request.latestArrivalMs != null && arrivalMs > request.latestArrivalMs) {
          rejected.push({
            key,
            label: `${legLabel(leg1)} → ${legLabel(leg2)}`,
            tripInstanceIds: [leg1.tripInstanceId, leg2.tripInstanceId],
            departureMs: leg1.departureMs,
            arrivalMs,
            reason: "after_cutoff",
            detail: `Arrives at ${formatHHMM(arrivalMs)}, after cutoff ${formatHHMM(request.latestArrivalMs)}`,
          });
          continue;
        }

        const marginS =
          Math.round((sBoard.departureMs - hubAlight.arrivalMs) / 1000) - minTransferS;
        feasible.push(
          buildItinerary(
            [leg1, leg2],
            request.plannedDepartureMs,
            walkAccessS,
            walkEgressS,
            marginS,
            departurePolicy,
          ),
        );
      }
    }
  }

  feasible.sort((a, b) => compareItineraries(a, b, request.plannedDepartureMs));
  rejected.sort((a, b) => a.departureMs - b.departureMs || a.key.localeCompare(b.key));

  return {
    best: feasible[0] ?? null,
    alternatives: feasible.slice(0, 6),
    rejected: rejected.slice(0, 8),
    coverage: truncated ? "bounded_alternatives" : "exhaustive_within_horizon",
    horizonMinutes,
    evaluatedCandidates,
  };
}

function compareItineraries(
  a: TransitItinerary,
  b: TransitItinerary,
  plannedDepartureMs: number,
): number {
  return (
    a.arrivalMs - b.arrivalMs ||
    a.elapsedSeconds - b.elapsedSeconds ||
    a.transfers - b.transfers ||
    Math.abs(a.startMs - plannedDepartureMs) - Math.abs(b.startMs - plannedDepartureMs) ||
    a.key.localeCompare(b.key)
  );
}

function makeLeg(trip: IndexedTrip, board: IndexedCall, alight: IndexedCall): TransitLeg {
  return {
    trip: trip.trip,
    day: trip.day,
    tripInstanceId: trip.tripInstanceId,
    route: trip.route,
    agency: trip.agency,
    headsign: trip.headsign,
    trainNumber: trip.trainNumber,
    ...(trip.hypothetical ? { hypothetical: true } : {}),
    boardPosition: board.position,
    alightPosition: alight.position,
    boardStopNumber: board.stopNumber,
    boardStopName: board.stopName,
    boardPlatform: board.platform,
    alightStopNumber: alight.stopNumber,
    alightStopName: alight.stopName,
    alightPlatform: alight.platform,
    departureMs: board.departureMs,
    arrivalMs: alight.arrivalMs,
  };
}

function buildItinerary(
  legs: readonly TransitLeg[],
  plannedDepartureMs: number,
  walkAccessS: number,
  walkEgressS: number,
  transferMarginSeconds: number | null,
  departurePolicy: DeparturePolicy = "advance_retime",
): TransitItinerary {
  const first = legs[0]!;
  const last = legs[legs.length - 1]!;
  const leaveForFirstMs = first.departureMs - walkAccessS * 1000;
  const startMs =
    departurePolicy === "fixed_home_departure"
      ? Math.min(plannedDepartureMs, leaveForFirstMs)
      : leaveForFirstMs;
  const arrivalMs = last.arrivalMs + walkEgressS * 1000;
  const rideSeconds = legs.reduce(
    (sum, leg) => sum + Math.round((leg.arrivalMs - leg.departureMs) / 1000),
    0,
  );
  const transferWaitS =
    legs.length > 1 ? Math.round((legs[1]!.departureMs - legs[0]!.arrivalMs) / 1000) : 0;
  const initialWaitS =
    departurePolicy === "fixed_home_departure"
      ? Math.max(0, Math.round((leaveForFirstMs - startMs) / 1000))
      : Math.max(0, Math.round((startMs - plannedDepartureMs) / 1000));
  const walkSeconds = walkAccessS + walkEgressS;
  return {
    key: legs.map((leg) => leg.tripInstanceId).join(">"),
    legs,
    transfers: legs.length - 1,
    startMs,
    arrivalMs,
    elapsedSeconds: Math.round((arrivalMs - startMs) / 1000),
    waitSeconds: initialWaitS + transferWaitS,
    walkSeconds,
    rideSeconds,
    transferMarginSeconds,
  };
}

function legLabel(leg: TransitLeg): string {
  const num = leg.trainNumber ? ` #${leg.trainNumber}` : "";
  return `${leg.route.name}${num} (${formatHHMM(leg.departureMs)} ${leg.boardStopName} → ${leg.alightStopName})`;
}

const HHMM_FORMAT = new Intl.DateTimeFormat("de-CH", {
  timeZone: "Europe/Zurich",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function formatHHMM(instantMs: number): string {
  return HHMM_FORMAT.format(instantMs);
}

function lowerBound(
  list: readonly { trip: IndexedTrip; callIndex: number }[],
  minDepartureMs: number,
): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const item = list[mid]!;
    if (item.trip.calls[item.callIndex]!.departureMs < minDepartureMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const EMPTY_SET: ReadonlySet<string> = new Set();
