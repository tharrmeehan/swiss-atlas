import { formatCount } from "../../../domain/format";
import type { Encoding } from "../../mobility/encoding";
import { LineBadge } from "../../mobility/ui/LineBadge";
import { personTitle } from "../../population/ui/labels";
import type { BaselineServiceSummary, PilotBaseline } from "../engine/pilot";
import type { PairedOutcome, ScenarioResult } from "../engine/replan";
import { formatHHMM } from "../engine/transit";
import type { CompareMode } from "../rendering/comparison";

type Props = {
  baseline: PilotBaseline | null;
  loading: boolean;
  error: string | null;
  selectedServiceId: string | null;
  result: ScenarioResult | null;
  stale: boolean;
  compareMode: CompareMode;
  selectedDemandId: string | null;
  encoding: Encoding;
  onSelectService: (tripInstanceId: string) => void;
  onRun: () => void;
  onReset: () => void;
  onCompareMode: (mode: CompareMode) => void;
  onSelectOutcome: (demandId: string) => void;
  onFocusDeparture: (service: BaselineServiceSummary) => void;
};

const COMPARE_MODES: readonly (readonly [CompareMode, string])[] = [
  ["baseline", "Baseline"],
  ["scenario", "Scenario"],
  ["difference", "Difference"],
];

export function formatSignedMinutes(seconds: number | null): string {
  if (seconds === null) return "—";
  const mins = Math.round(seconds / 60);
  if (mins === 0) return "0 min";
  return mins > 0 ? `+${mins} min` : `${mins} min`;
}

/** Scenario Lab workspace: target a departure, cancel it, compare outcomes and reset cleanly. */
export function ScenarioPanel(props: Props) {
  const {
    baseline,
    loading,
    error,
    selectedServiceId,
    result,
    stale,
    compareMode,
    selectedDemandId,
    encoding,
  } = props;

  const target =
    baseline?.services.find((s) => s.tripInstanceId === selectedServiceId) ??
    baseline?.suggestedService ??
    null;

  return (
    <div className="population-panel scenario-panel">
      <p>
        <strong>Scenario Lab · Hypothetical.</strong> Advance-notice disruption experiment on the
        Baden–Mägenwil–Zürich rail pilot ({baseline?.serviceDate ?? "2027-01-13"}). Assigned
        synthetic riders are modelled responses, not observed passengers.
      </p>

      {loading && <p role="status">Building pilot baseline cohort…</p>}
      {error && <p role="alert">{error}</p>}

      {baseline && (
        <>
          <fieldset>
            <legend>Cancel one departure</legend>
            <label className="scenario-field">
              <span>Scheduled service with assigned riders</span>
              <select
                aria-label="Scheduled departure to cancel"
                value={target?.tripInstanceId ?? ""}
                onChange={(event) => {
                  props.onSelectService(event.target.value);
                }}
              >
                {baseline.services.slice(0, 40).map((service) => (
                  <option key={service.tripInstanceId} value={service.tripInstanceId}>
                    {formatHHMM(service.firstBoardMs)} {service.routeName}
                    {service.trainNumber ? ` #${service.trainNumber}` : ""} → {service.headsign} (
                    {service.riders} riders)
                  </option>
                ))}
              </select>
            </label>

            {target && (
              <div className="scenario-preview" data-testid="scenario-target-preview">
                <div className="scenario-preview-head">
                  <LineBadge
                    paint={encoding.paint(
                      { id: target.routeId, category: target.category },
                      "rail",
                    )}
                  >
                    {target.routeName}
                  </LineBadge>
                  <strong>
                    {target.headsign}
                    {target.trainNumber ? ` · #${target.trainNumber}` : ""}
                  </strong>
                </div>
                <p className="fact-note">
                  {target.agency} · Departs {formatHHMM(target.firstBoardMs)} from{" "}
                  {target.firstBoardStopName} · {baseline.serviceDate}
                </p>
                <p className="fact-note">
                  <strong>{target.riders}</strong> assigned synthetic riders in pilot sample (~
                  {formatCount(target.weightedRiders)} weighted).{" "}
                  {target.samplePairs.length > 0 && `Pairs: ${target.samplePairs.join(", ")}.`}
                </p>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => {
                    props.onFocusDeparture(target);
                  }}
                >
                  Jump clock to {formatHHMM(target.firstBoardMs)}
                </button>
              </div>
            )}

            <div className="roads-actions">
              <button type="button" className="button" disabled={!target} onClick={props.onRun}>
                {result && !stale ? "Rerun scenario" : "Run scenario"}
              </button>
              <button
                type="button"
                className="text-button"
                disabled={!result && !stale}
                onClick={props.onReset}
              >
                Reset
              </button>
            </div>
            {stale && (
              <p className="remark" role="status">
                Draft edited since last run. Press Run scenario to recompute.
              </p>
            )}
          </fieldset>

          {result && (
            <>
              <fieldset>
                <legend>Compare on the map</legend>
                <div className="views" role="group" aria-label="Comparison view">
                  {COMPARE_MODES.map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={compareMode === mode}
                      onClick={() => {
                        props.onCompareMode(mode);
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="fact-note">
                  {compareMode === "baseline"
                    ? "Showing the original timetable and baseline rider itinerary."
                    : compareMode === "scenario"
                      ? "Canceled departure removed from vehicles; showing replacement itinerary."
                      : "Dashed ghost line shows the former itinerary; solid line shows the replacement."}
                </p>
              </fieldset>

              <section aria-label="Scenario results summary" data-testid="scenario-summary">
                <dl className="run-numbers">
                  <div>
                    <dt>Directly exposed</dt>
                    <dd>{result.metrics.directlyExposedDemands}</dd>
                  </div>
                  <div>
                    <dt>Completed in both</dt>
                    <dd>
                      {result.metrics.completedChanged} replanned ({result.metrics.completedBoth}{" "}
                      total)
                    </dd>
                  </div>
                  <div>
                    <dt>No feasible alternative</dt>
                    <dd>{result.metrics.lostCompletion + result.metrics.unresolved}</dd>
                  </div>
                  <div>
                    <dt>Arrival shift (paired)</dt>
                    <dd>
                      {result.metrics.completedChanged > 0
                        ? `mean ${formatSignedMinutes((result.metrics.arrivalDelta.totalPersonMinutes * 60) / result.metrics.completedChanged)} among ${result.metrics.completedChanged} replanned`
                        : "0 min"}
                    </dd>
                  </div>
                  <div>
                    <dt>Total signed shift</dt>
                    <dd>
                      {result.metrics.arrivalDelta.totalPersonMinutes > 0
                        ? `+${result.metrics.arrivalDelta.totalPersonMinutes}`
                        : result.metrics.arrivalDelta.totalPersonMinutes}{" "}
                      rider-min (cohort mean{" "}
                      {formatSignedMinutes(result.metrics.arrivalDelta.meanSeconds)}, p95{" "}
                      {formatSignedMinutes(result.metrics.arrivalDelta.p95Seconds)})
                    </dd>
                  </div>
                </dl>
                <p className="fact-note">
                  Coverage: exhaustive within advance-notice window (−10 / +90 min) across{" "}
                  {formatCount(result.metrics.totalDemands)} pilot trips ({result.computeMs} ms).
                </p>
              </section>

              {result.serviceDeltas.length > 0 && (
                <section aria-label="Boarding changes by service">
                  <p className="scenario-subheading">Boardings on touched services</p>
                  <ul className="scenario-list">
                    {result.serviceDeltas.slice(0, 6).map((svc) => (
                      <li key={svc.tripInstanceId} className="scenario-service-row">
                        <span>
                          <strong>{svc.routeName}</strong> → {svc.headsign}
                          {svc.canceled ? " (canceled)" : ""}
                        </span>
                        <span
                          className="scenario-delta"
                          data-sign={
                            svc.deltaBoardings < 0 ? "neg" : svc.deltaBoardings > 0 ? "pos" : "zero"
                          }
                        >
                          {svc.baselineBoardings} → {svc.scenarioBoardings} (
                          {svc.deltaBoardings > 0 ? `+${svc.deltaBoardings}` : svc.deltaBoardings})
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <section aria-label="Affected synthetic riders" data-testid="scenario-riders">
                <p className="scenario-subheading">
                  Affected synthetic riders ({result.affectedOutcomes.length})
                </p>
                {result.affectedOutcomes.length === 0 ? (
                  <p className="fact-note">No assigned riders affected.</p>
                ) : (
                  <ul className="scenario-list">
                    {result.affectedOutcomes.map((outcome) => (
                      <RiderRow
                        key={outcome.demand.demandId}
                        outcome={outcome}
                        selected={outcome.demand.demandId === selectedDemandId}
                        onSelect={() => {
                          props.onSelectOutcome(outcome.demand.demandId);
                        }}
                      />
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </>
      )}
    </div>
  );
}

function RiderRow({
  outcome,
  selected,
  onSelect,
}: {
  outcome: PairedOutcome;
  selected: boolean;
  onSelect: () => void;
}) {
  const lost = outcome.partition === "lost_completion" || outcome.partition === "unresolved";
  const badge = lost
    ? outcome.partition === "unresolved"
      ? "Unresolved"
      : "No alternative"
    : formatSignedMinutes(outcome.arrivalDeltaSeconds);
  return (
    <li>
      <button
        type="button"
        className="scenario-rider-btn"
        aria-current={selected ? "true" : undefined}
        onClick={onSelect}
      >
        <span>
          <strong>{personTitle(outcome.demand.person)}</strong> · {outcome.demand.originName} →{" "}
          {outcome.demand.destinationName}
        </span>
        <span className="scenario-delta" data-sign={lost ? "neg" : "pos"}>
          {badge}
        </span>
      </button>
    </li>
  );
}
