/** Turns a run of Scenario Lab into the trips and train changes that Regional impact reads. */
import type { Timetable } from "../../mobility/data/timetable";
import type { ServiceCalendar } from "../../mobility/engine/time";
import type { PilotBaseline } from "../../scenarios/engine/pilot";
import type {
  OutcomePartition,
  PairedOutcome,
  ScenarioResult,
} from "../../scenarios/engine/replan";
import { formatHHMM, type TransitItinerary } from "../../scenarios/engine/transit";
import type { Outcome, PairedTrip, TravelLeg } from "./dataset";
import { pathLengths } from "./distance";
import type { SupplyEdits } from "./reach";

const OUTCOME: Record<OutcomePartition, Outcome> = {
  completed_both: "completed",
  lost_completion: "lost",
  gained_completion: "gained",
  incomplete_both: "incomplete",
  removed_demand: "removed",
  unresolved: "unresolved",
};

export const stationId = (number: number): string => `station:${number}`;
export const numberOf = (id: string): number => Number(id.slice("station:".length));

export function pilotTrips(
  outcomes: readonly PairedOutcome[],
  timetable: Timetable,
): readonly PairedTrip[] {
  const metres = pathLengths(timetable);
  return outcomes.map((outcome): PairedTrip => {
    const { demand, baseline, scenario } = outcome;
    return {
      demandId: demand.demandId,
      person: String(demand.person),
      originId: stationId(demand.originStop),
      destination: demand.destinationName,
      plannedMinute: demand.plannedDepartureMin,
      beforeMode: outcome.baselineMode,
      afterMode: outcome.scenarioMode,
      outcome: OUTCOME[outcome.partition],
      changed: outcome.changed,
      ...(baseline ? { beforeArrival: baseline.arrivalMs } : {}),
      ...(scenario ? { afterArrival: scenario.arrivalMs } : {}),
      before: travelLegs(baseline, metres),
      after: travelLegs(scenario, metres),
    };
  });
}

function travelLegs(
  itinerary: TransitItinerary | null,
  metres: ReturnType<typeof pathLengths>,
): TravelLeg[] {
  return (itinerary?.legs ?? []).map((leg) => ({
    label: `${leg.route.name} ${formatHHMM(leg.departureMs)} ${leg.boardStopName} → ${leg.alightStopName}`,
    mode: "rail",
    segments: Array.from({ length: leg.alightPosition - leg.boardPosition }, (_, index) => {
      const position = leg.boardPosition + index;
      const length = metres(leg.trip, position);
      return {
        id: `${leg.tripInstanceId}:${position}`,
        ...(length === undefined ? {} : { metres: length }),
      };
    }),
  }));
}

export function supplyEdits(result: ScenarioResult): SupplyEdits {
  return {
    canceled: [...result.canceledTripInstanceIds].sort(),
    delays: [...result.delayedTrips].sort(([a], [b]) => a.localeCompare(b)),
    additions: result.scenario.interventions.flatMap((edit) =>
      edit.kind === "add_trip"
        ? [
            {
              templateTripInstanceId: edit.templateTripInstanceId,
              newTripInstanceId: edit.newTripInstanceId,
              departureShiftSeconds: edit.departureShiftSeconds,
              label: edit.label,
            },
          ]
        : [],
    ),
  };
}

/** The instants the changed trains leave: at the first stop with assigned riders, if there is one. */
function departures(
  baseline: PilotBaseline,
  { canceled, delays, additions }: SupplyEdits,
): number[] {
  const leaves = (id: string, shift = 0): number[] => {
    const instant =
      baseline.services.find(({ tripInstanceId }) => tripInstanceId === id)?.firstBoardMs ??
      baseline.index.byInstanceId.get(id)?.calls.find(({ boarding }) => boarding)?.departureMs;
    return instant === undefined ? [] : [instant + shift * 1000];
  };
  return [
    ...canceled.flatMap((id) => leaves(id)),
    ...delays.flatMap(([id]) => leaves(id)),
    ...additions.flatMap((extra) =>
      leaves(extra.templateTripInstanceId, extra.departureShiftSeconds),
    ),
  ];
}

/** Everybody sets out when the first changed train leaves, or the suggested one if none changes. */
export function defaultDeparture(baseline: PilotBaseline, edits: SupplyEdits): number | null {
  const all = departures(baseline, edits);
  return all.length > 0 ? Math.min(...all) : (baseline.suggestedService?.firstBoardMs ?? null);
}

const NIGHT_ENDS = "05:00";

/** `HH:MM` on the service date. For a train of the late evening, small hours are those after it. */
export function departureAt(
  calendar: ServiceCalendar,
  serviceDate: string,
  time: string,
  usual: number,
): number | null {
  const day = calendar.dayIndex(serviceDate);
  const late = day !== null && usual >= calendar.at(day, 20, 0) && time < NIGHT_ENDS;
  return calendar.parse(`${late ? calendar.date(day + 1) : serviceDate}T${time}`);
}

/** Closing a road changes no train, so a run that does only this has nothing to analyse here. */
export const supported = (result: ScenarioResult): boolean =>
  result.scenario.interventions.some((edit) => edit.kind !== "close_road");
