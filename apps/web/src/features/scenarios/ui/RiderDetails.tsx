import type { Encoding } from "../../mobility/encoding";
import { LineBadge } from "../../mobility/ui/LineBadge";
import type { PairedOutcome } from "../engine/replan";
import { formatHHMM, type TransitItinerary } from "../engine/transit";
import { formatSignedMinutes } from "./ScenarioPanel";

type Props = {
  outcome: PairedOutcome;
  encoding: Encoding;
  onJumpToDivergence: (instantMs: number) => void;
  onShowComparison: () => void;
  onViewResident: (person: number) => void;
};

/** Paired baseline vs scenario itinerary explanation for one affected synthetic commuter. */
export function RiderDetails({
  outcome,
  encoding,
  onJumpToDivergence,
  onShowComparison,
  onViewResident,
}: Props) {
  const { demand, baseline, scenario, firstDivergence, rejectedCandidates } = outcome;
  const lost = outcome.partition === "lost_completion" || outcome.partition === "unresolved";

  return (
    <div data-testid="scenario-rider-details">
      <p className="subtitle">
        Hypothetical scenario response · {demand.originName} → {demand.destinationName}
      </p>
      <p className="trip-status" data-state={lost ? "finished" : "moving"}>
        {lost
          ? "No feasible rail alternative in search window"
          : `Arrival shift: ${formatSignedMinutes(outcome.arrivalDeltaSeconds)} (${formatSignedMinutes(outcome.elapsedDeltaSeconds)} elapsed)`}
      </p>
      <p className="remark">{outcome.explanation}</p>

      <div className="trip-actions">
        {firstDivergence && (
          <button
            type="button"
            onClick={() => {
              onJumpToDivergence(firstDivergence.timeMs);
            }}
          >
            Jump to missed connection ({formatHHMM(firstDivergence.timeMs)})
          </button>
        )}
        <button type="button" onClick={onShowComparison}>
          Show on map
        </button>
        <button
          type="button"
          onClick={() => {
            onViewResident(demand.person);
          }}
        >
          View resident
        </button>
      </div>

      {firstDivergence && (
        <dl className="facts">
          <div>
            <dt>First divergence</dt>
            <dd>
              {formatHHMM(firstDivergence.timeMs)} at {firstDivergence.stopName}
              <span className="fact-note">{firstDivergence.reason}</span>
            </dd>
          </div>
          <div>
            <dt>Planned window</dt>
            <dd>
              {formatHHMM(demand.plannedDepartureMs)} to {formatHHMM(demand.plannedArrivalMs)}
              <span className="fact-note">
                Advance notice · search coverage: {outcome.coverage.replaceAll("_", " ")}
              </span>
            </dd>
          </div>
          {outcome.transfer.status !== "none" && (
            <div>
              <dt>Transfer margin</dt>
              <dd>
                {outcome.transfer.status.replaceAll("_", " ")}
                <span className="fact-note">
                  {outcome.transfer.hubStopName ? `At ${outcome.transfer.hubStopName}: ` : ""}
                  baseline {formatSignedMinutes(outcome.transfer.originalMarginSeconds)} → scenario{" "}
                  {formatSignedMinutes(outcome.transfer.revisedMarginSeconds)}
                </span>
              </dd>
            </div>
          )}
        </dl>
      )}

      <ItineraryBlock
        title="Baseline itinerary (former)"
        itinerary={baseline}
        encoding={encoding}
        empty="No baseline rail connection"
      />

      <ItineraryBlock
        title="Scenario itinerary (replacement)"
        itinerary={scenario}
        encoding={encoding}
        empty="No feasible alternative within advance-notice search window"
      />

      {rejectedCandidates.length > 0 && (
        <section aria-label="Rejected alternatives">
          <p className="scenario-subheading">Rejected alternatives</p>
          <ul className="scenario-rejected">
            {rejectedCandidates.slice(0, 5).map((cand) => (
              <li key={cand.key}>
                <strong>{cand.label}</strong>
                <span className="fact-note">
                  [{cand.reason}] {cand.detail}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export function ItineraryBlock({
  title,
  itinerary,
  encoding,
  empty,
  span = "Door-to-door",
}: {
  title: string;
  itinerary: TransitItinerary | null;
  encoding: Encoding;
  empty: string;
  /** What the times go from and to. */
  span?: string;
}) {
  return (
    <section className="scenario-itinerary">
      <p className="scenario-subheading">{title}</p>
      {!itinerary ? (
        <p className="fact-note">{empty}</p>
      ) : (
        <>
          <p className="fact-note">
            {span} {formatHHMM(itinerary.startMs)} → {formatHHMM(itinerary.arrivalMs)} (
            {Math.round(itinerary.elapsedSeconds / 60)} min · {itinerary.transfers}{" "}
            {itinerary.transfers === 1 ? "change" : "changes"})
          </p>
          <ol className="scenario-legs">
            {itinerary.legs.map((leg) => (
              <li key={`${leg.tripInstanceId}-${leg.boardPosition}`}>
                <LineBadge paint={encoding.paint(leg.route, "rail")}>{leg.route.name}</LineBadge>{" "}
                <span>
                  {formatHHMM(leg.departureMs)} {leg.boardStopName}
                  {leg.boardPlatform ? ` (Pl. ${leg.boardPlatform})` : ""} →{" "}
                  {formatHHMM(leg.arrivalMs)} {leg.alightStopName}
                  {leg.alightPlatform ? ` (Pl. ${leg.alightPlatform})` : ""}
                </span>
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
