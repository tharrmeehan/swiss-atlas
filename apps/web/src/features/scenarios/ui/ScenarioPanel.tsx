import { useRef, type Ref } from "react";
import type { ScenariosController, ScenarioEditKind } from "../../../app/useScenarios";
import { formatCount } from "../../../domain/format";
import type { Encoding } from "../../mobility/encoding";
import { LineBadge } from "../../mobility/ui/LineBadge";
import { personTitle } from "../../population/ui/labels";
import { PILOT_CORRIDORS, type BaselineServiceSummary } from "../engine/pilot";
import { formatClockSeconds, PILOT_CLOSABLE_EDGES, PILOT_ROAD_GRAPH } from "../engine/pilotRoads";
import type { PairedOutcome } from "../engine/replan";
import type { Intervention } from "../engine/schema";
import { formatHHMM } from "../engine/transit";
import type { CompareMode } from "../rendering/comparison";

type Props = {
  scenarios: ScenariosController;
  encoding: Encoding;
  onRun: () => void;
  onReset: () => void;
  /** Opens what the run means for places, travelers and emissions. */
  onImpact: () => void;
  impactRef?: Ref<HTMLButtonElement>;
  onSelectOutcome: (demandId: string) => void;
  onSelectRoadOutcome: (demandId: string) => void;
  onFocusDeparture: (service: BaselineServiceSummary) => void;
  onFocusSeconds: (seconds: number) => void;
};

const EDIT_KINDS: readonly (readonly [ScenarioEditKind, string])[] = [
  ["cancel_trip", "Cancel train"],
  ["delay_trip", "Delay train"],
  ["close_road", "Close road"],
  ["add_trip", "Extra train"],
  ["reduce_commute_demand", "Work from home"],
];

const DELAY_PRESETS = [5, 10, 15] as const;
const WFH_PRESETS = [10, 25, 50] as const;
const EXTRA_SHIFT_PRESETS = [-10, -5, 5, 10] as const;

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

function summarizeIntervention(edit: Intervention): string {
  switch (edit.kind) {
    case "cancel_trip":
      return `Cancel ${edit.tripInstanceId}`;
    case "delay_trip":
      return `Delay ${edit.tripInstanceId} (+${Math.round(edit.delaySeconds / 60)} min)`;
    case "close_road":
      return `Close ${PILOT_ROAD_GRAPH.edges.get(edit.edgeKey)?.name ?? edit.edgeKey} [${formatClockSeconds(edit.startSeconds)}, ${formatClockSeconds(edit.endSeconds)})`;
    case "add_trip": {
      const mins = Math.round(edit.departureShiftSeconds / 60);
      return `Extra hypothetical train (${mins > 0 ? `+${mins}` : mins} min from template)`;
    }
    case "reduce_commute_demand":
      return `Work from home (${Math.round(edit.fraction * 100)}% of work commuters)`;
  }
}

function downloadFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 500);
}

/**
 * Scenario Lab workspace: create single or combined P0/P1 edits across two pilot corridors,
 * undo/redo/duplicate, compare on the shared map & clock, export/import JSON & CSV, and reset.
 */
export function ScenarioPanel({
  scenarios,
  encoding,
  onRun,
  onReset,
  onImpact,
  impactRef,
  onSelectOutcome,
  onSelectRoadOutcome,
  onFocusDeparture,
  onFocusSeconds,
}: Props) {
  const {
    corridorScope,
    baseline,
    loading,
    error,
    importStatus,
    title,
    editKind,
    selectedServiceId,
    delayMinutes,
    holdStopSequence,
    extraShiftMinutes,
    wfhPercent,
    selectedEdgeKey,
    closureStart,
    closureEnd,
    queuedInterventions,
    canUndo,
    canRedo,
    result,
    roadResult,
    stale,
    compareMode,
    sortBy,
    selectedDemandId,
    selectedRoadDemandId,
  } = scenarios;

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const target =
    baseline?.services.find((s) => s.tripInstanceId === selectedServiceId) ??
    baseline?.suggestedService ??
    null;
  const targetIndexed = target ? baseline?.index.byInstanceId.get(target.tripInstanceId) : null;
  const selectedEdge = PILOT_ROAD_GRAPH.edges.get(selectedEdgeKey) ?? PILOT_CLOSABLE_EDGES[0];
  const reverseEdge = selectedEdge?.reverseEdgeKey
    ? PILOT_ROAD_GRAPH.edges.get(selectedEdge.reverseEdgeKey)
    : null;

  const sortedAffected = result
    ? [...result.affectedOutcomes].sort((a, b) =>
        sortBy === "person"
          ? a.demand.person - b.demand.person || a.demand.tripIndex - b.demand.tripIndex
          : Math.abs(b.arrivalDeltaSeconds ?? 0) - Math.abs(a.arrivalDeltaSeconds ?? 0) ||
            a.demand.person - b.demand.person,
      )
    : [];

  const needsServicePicker =
    editKind === "cancel_trip" || editKind === "delay_trip" || editKind === "add_trip";

  return (
    <div className="population-panel scenario-panel">
      <p>
        <strong>Scenario Lab · Hypothetical.</strong> Advance-notice disruption experiment on{" "}
        {baseline?.serviceDate ?? "2027-01-13"}. Assigned synthetic riders and detoured cars are
        modelled responses, not observed traffic.
      </p>

      <label className="scenario-field">
        <span>Pilot corridor</span>
        <select
          aria-label="Pilot corridor"
          value={corridorScope}
          onChange={(event) => {
            scenarios.setCorridorScope(event.target.value);
          }}
        >
          {PILOT_CORRIDORS.map((c) => (
            <option key={c.scope} value={c.scope}>
              {c.label}
            </option>
          ))}
        </select>
      </label>

      {loading && <p role="status">Building pilot baseline cohort…</p>}
      {error && <p role="alert">{error}</p>}
      {importStatus && (
        <p className="remark" role="status">
          {importStatus}
        </p>
      )}

      {baseline && (
        <>
          <fieldset>
            <legend>Intervention</legend>
            <div className="scenario-presets" role="group" aria-label="Intervention type">
              {EDIT_KINDS.map(([kind, label]) => (
                <button
                  key={kind}
                  type="button"
                  className="scenario-chip"
                  aria-pressed={editKind === kind}
                  onClick={() => {
                    scenarios.setEditKind(kind);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            <label className="scenario-field">
              <span>Scenario name (optional)</span>
              <input
                type="text"
                aria-label="Scenario name"
                placeholder="e.g. Morning peak S19 disruption"
                value={title}
                onChange={(event) => {
                  scenarios.setTitle(event.target.value);
                }}
              />
            </label>

            {needsServicePicker && (
              <>
                <label className="scenario-field">
                  <span>
                    {editKind === "add_trip"
                      ? "Template service (verified stop pattern)"
                      : "Scheduled service with assigned riders"}
                  </span>
                  <select
                    aria-label="Scheduled departure"
                    value={target?.tripInstanceId ?? ""}
                    onChange={(event) => {
                      scenarios.selectService(event.target.value);
                    }}
                  >
                    {baseline.services.slice(0, 40).map((service) => (
                      <option key={service.tripInstanceId} value={service.tripInstanceId}>
                        {formatHHMM(service.firstBoardMs)} {service.routeName}
                        {service.trainNumber ? ` #${service.trainNumber}` : ""} → {service.headsign}{" "}
                        ({service.riders} riders)
                      </option>
                    ))}
                  </select>
                </label>

                {editKind === "delay_trip" && (
                  <>
                    <div className="scenario-field">
                      <span>Delay duration (minutes)</span>
                      <div className="scenario-presets">
                        {DELAY_PRESETS.map((mins) => (
                          <button
                            key={mins}
                            type="button"
                            className="scenario-chip"
                            aria-pressed={delayMinutes === mins}
                            onClick={() => {
                              scenarios.setDelayMinutes(mins);
                            }}
                          >
                            +{mins} min
                          </button>
                        ))}
                        <input
                          type="number"
                          min={1}
                          max={360}
                          step={1}
                          aria-label="Custom delay minutes"
                          className="scenario-num"
                          value={delayMinutes}
                          onChange={(event) => {
                            scenarios.setDelayMinutes(Number(event.target.value));
                          }}
                        />
                      </div>
                    </div>

                    {targetIndexed && targetIndexed.calls.length > 2 && (
                      <label className="scenario-field">
                        <span>Apply delay from</span>
                        <select
                          aria-label="Apply delay from stop"
                          value={holdStopSequence}
                          onChange={(event) => {
                            scenarios.setHoldStopSequence(Number(event.target.value));
                          }}
                        >
                          <option value={0}>Whole trip (uniform shift)</option>
                          {targetIndexed.calls.slice(0, -1).map((call) => (
                            <option key={call.position} value={call.position}>
                              Hold departure at {call.stopName} ({formatHHMM(call.departureMs)})
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </>
                )}

                {editKind === "add_trip" && (
                  <div className="scenario-field">
                    <span>Hypothetical extra departure offset (minutes)</span>
                    <div className="scenario-presets">
                      {EXTRA_SHIFT_PRESETS.map((mins) => (
                        <button
                          key={mins}
                          type="button"
                          className="scenario-chip"
                          aria-pressed={extraShiftMinutes === mins}
                          onClick={() => {
                            scenarios.setExtraShiftMinutes(mins);
                          }}
                        >
                          {mins > 0 ? `+${mins}` : mins} min
                        </button>
                      ))}
                    </div>
                    <p className="fact-note">
                      Explicitly hypothetical extra service cloning the template stop pattern. Does
                      not imply real fleet or timetable feasibility.
                    </p>
                  </div>
                )}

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
                        onFocusDeparture(target);
                      }}
                    >
                      Jump clock to {formatHHMM(target.firstBoardMs)}
                    </button>
                  </div>
                )}
              </>
            )}

            {editKind === "reduce_commute_demand" && (
              <div className="scenario-field">
                <span>Eligible work commuters staying home (%)</span>
                <div className="scenario-presets">
                  {WFH_PRESETS.map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      className="scenario-chip"
                      aria-pressed={wfhPercent === pct}
                      onClick={() => {
                        scenarios.setWfhPercent(pct);
                      }}
                    >
                      {pct}%
                    </button>
                  ))}
                  <input
                    type="number"
                    min={1}
                    max={100}
                    step={1}
                    aria-label="Custom work-from-home percent"
                    className="scenario-num"
                    value={wfhPercent}
                    onChange={(event) => {
                      scenarios.setWfhPercent(Number(event.target.value));
                    }}
                  />
                </div>
                <p className="fact-note">
                  Seeded selection of work commuters; retains home activity and counts suppressed
                  commutes separately from stranded travellers.
                </p>
              </div>
            )}

            {editKind === "close_road" && (
              <>
                <label className="scenario-field">
                  <span>Directed road segment (private cars only)</span>
                  <select
                    aria-label="Directed road segment"
                    value={selectedEdgeKey}
                    onChange={(event) => {
                      scenarios.selectEdge(event.target.value);
                    }}
                  >
                    {PILOT_CLOSABLE_EDGES.map((edge) => (
                      <option key={edge.edgeKey} value={edge.edgeKey}>
                        {edge.name} · {edge.directionLabel}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="scenario-window">
                  <label className="scenario-field">
                    <span>Start (inclusive)</span>
                    <input
                      type="time"
                      aria-label="Closure start time"
                      value={closureStart}
                      onChange={(event) => {
                        scenarios.setClosureStart(event.target.value);
                      }}
                    />
                  </label>
                  <label className="scenario-field">
                    <span>End (exclusive)</span>
                    <input
                      type="time"
                      aria-label="Closure end time"
                      value={closureEnd}
                      onChange={(event) => {
                        scenarios.setClosureEnd(event.target.value);
                      }}
                    />
                  </label>
                </div>

                {selectedEdge && (
                  <div className="scenario-preview" data-testid="scenario-road-preview">
                    <strong>
                      {selectedEdge.name} · {selectedEdge.directionLabel}
                    </strong>
                    <p className="fact-note">
                      Half-open car entry block [{closureStart}, {closureEnd}). Private-car
                      intervention only: scheduled buses and footpaths stay open.
                      {reverseEdge ? ` Reverse (${reverseEdge.directionLabel}) stays open.` : ""}
                    </p>
                  </div>
                )}
              </>
            )}

            {queuedInterventions.length > 0 && (
              <div className="scenario-preview" data-testid="scenario-queue">
                <strong>Combined edits ({queuedInterventions.length})</strong>
                <ul className="scenario-list">
                  {queuedInterventions.map((item) => (
                    <li key={item.id} className="scenario-service-row">
                      <span>{summarizeIntervention(item)}</span>
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => {
                          scenarios.removeQueuedIntervention(item.id);
                        }}
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="roads-actions">
              <button
                type="button"
                className="button"
                disabled={needsServicePicker && !target && queuedInterventions.length === 0}
                onClick={onRun}
              >
                {result && !stale ? "Rerun scenario" : "Run scenario"}
              </button>
              <button type="button" className="text-button" onClick={scenarios.addCurrentToQueue}>
                + Combine edit
              </button>
              <button
                type="button"
                className="text-button"
                disabled={!result && !stale && queuedInterventions.length === 0}
                onClick={onReset}
              >
                Reset
              </button>
            </div>
            <div className="scenario-io-actions">
              <button
                type="button"
                className="text-button"
                disabled={!canUndo}
                onClick={scenarios.undo}
              >
                Undo
              </button>
              <button
                type="button"
                className="text-button"
                disabled={!canRedo}
                onClick={scenarios.redo}
              >
                Redo
              </button>
              <button type="button" className="text-button" onClick={scenarios.duplicateDraft}>
                Duplicate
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
              <button
                ref={impactRef}
                type="button"
                className="scenario-chip scenario-impact"
                onClick={onImpact}
              >
                Regional impact
                <span className="fact-note">Reach, travelers and CO₂e of this run</span>
              </button>
              <fieldset>
                <legend>Compare on the map</legend>
                <div className="views" role="group" aria-label="Comparison view">
                  {COMPARE_MODES.map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={compareMode === mode}
                      onClick={() => {
                        scenarios.setCompareMode(mode);
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="fact-note">
                  {compareMode === "baseline"
                    ? "Showing the original baseline route and schedule."
                    : compareMode === "scenario"
                      ? roadResult && result.scenario.interventions.length === 1
                        ? "Closed segment marked; showing detoured private-car route."
                        : "Showing scenario vehicles and replacement itinerary."
                      : "Dashed ghost line shows the former route; solid line shows the replacement."}
                </p>
              </fieldset>

              {roadResult && result.scenario.interventions.length === 1 ? (
                <>
                  <section aria-label="Road closure summary" data-testid="scenario-road-summary">
                    <dl className="run-numbers">
                      <div>
                        <dt>Cars entering in window</dt>
                        <dd>{roadResult.exposedCount}</dd>
                      </div>
                      <div>
                        <dt>Detoured</dt>
                        <dd>{roadResult.detouredCount}</dd>
                      </div>
                      <div>
                        <dt>No eligible detour</dt>
                        <dd>{roadResult.strandedCount}</dd>
                      </div>
                      <div>
                        <dt>Total car-minutes shift</dt>
                        <dd>
                          +{roadResult.totalCarMinutesDelta} car-min (+
                          {roadResult.totalCarKmDelta.toFixed(1)} car-km)
                        </dd>
                      </div>
                    </dl>
                    <p className="fact-note">
                      Unweighted private cars across {roadResult.outcomes.length} pilot corridor
                      trips ({roadResult.computeMs} ms). Buses and footpaths unaffected.
                    </p>
                  </section>

                  {roadResult.edgeDeltas.length > 0 && (
                    <section aria-label="Directed road edge entry changes">
                      <p className="scenario-subheading">Directed edge entries (unweighted cars)</p>
                      <ul className="scenario-list">
                        {roadResult.edgeDeltas.slice(0, 6).map((edge) => (
                          <li key={edge.edgeKey} className="scenario-service-row">
                            <span>
                              <strong>{edge.edgeName}</strong>
                              {edge.closed ? " (closed)" : ""}
                            </span>
                            <span
                              className="scenario-delta"
                              data-sign={
                                edge.deltaEntries < 0
                                  ? "neg"
                                  : edge.deltaEntries > 0
                                    ? "pos"
                                    : "zero"
                              }
                            >
                              {edge.baselineEntries} → {edge.scenarioEntries} (
                              {edge.deltaEntries > 0 ? `+${edge.deltaEntries}` : edge.deltaEntries})
                            </span>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}

                  <section aria-label="Corridor car trips" data-testid="scenario-road-trips">
                    <p className="scenario-subheading">
                      Corridor car trips ({roadResult.outcomes.length})
                    </p>
                    <ul className="scenario-list">
                      {roadResult.outcomes.map((o) => (
                        <li key={o.demand.demandId}>
                          <button
                            type="button"
                            className="scenario-rider-btn"
                            aria-current={
                              o.demand.demandId === selectedRoadDemandId ? "true" : undefined
                            }
                            onClick={() => {
                              onSelectRoadOutcome(o.demand.demandId);
                              onFocusSeconds(o.demand.departureSeconds);
                            }}
                          >
                            <span>
                              <strong>{formatClockSeconds(o.demand.departureSeconds)}</strong>{" "}
                              {o.demand.originName} → {o.demand.destinationName}
                            </span>
                            <span className="scenario-delta" data-sign={o.changed ? "neg" : "zero"}>
                              {o.changed
                                ? formatSignedMinutes(o.arrivalDeltaSeconds)
                                : "Unaffected"}
                            </span>
                          </button>
                          {o.demand.demandId === selectedRoadDemandId && (
                            <p className="fact-note">{o.explanation}</p>
                          )}
                        </li>
                      ))}
                    </ul>
                  </section>
                </>
              ) : (
                <>
                  <section aria-label="Scenario results summary" data-testid="scenario-summary">
                    <dl className="run-numbers">
                      <div>
                        <dt>Directly exposed</dt>
                        <dd>{result.metrics.directlyExposedDemands}</dd>
                      </div>
                      <div>
                        <dt>Completed in both</dt>
                        <dd>
                          {result.metrics.completedChanged} replanned (
                          {result.metrics.completedBoth} total)
                        </dd>
                      </div>
                      <div>
                        <dt>Missed baseline transfers</dt>
                        <dd>{result.metrics.missedBaselineTransfers}</dd>
                      </div>
                      <div>
                        <dt>No feasible alternative</dt>
                        <dd>{result.metrics.lostCompletion + result.metrics.unresolved}</dd>
                      </div>
                      {result.metrics.removedDemand > 0 && (
                        <div>
                          <dt>Suppressed (WFH)</dt>
                          <dd>{result.metrics.removedDemand}</dd>
                        </div>
                      )}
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
                      Coverage: {result.solverCoverage.replaceAll("_", " ")} (−10 / +90 min) across{" "}
                      {formatCount(result.metrics.totalDemands)} pilot trips ({result.computeMs}{" "}
                      ms).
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
                              {svc.canceled
                                ? " (canceled)"
                                : svc.hypothetical
                                  ? " (hypothetical)"
                                  : svc.delayedSeconds > 0
                                    ? ` (+${Math.round(svc.delayedSeconds / 60)} min)`
                                    : ""}
                            </span>
                            <span
                              className="scenario-delta"
                              data-sign={
                                svc.deltaBoardings < 0
                                  ? "neg"
                                  : svc.deltaBoardings > 0
                                    ? "pos"
                                    : "zero"
                              }
                            >
                              {svc.baselineBoardings} → {svc.scenarioBoardings} (
                              {svc.deltaBoardings > 0
                                ? `+${svc.deltaBoardings}`
                                : svc.deltaBoardings}
                              )
                            </span>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}

                  <section aria-label="Affected synthetic riders" data-testid="scenario-riders">
                    <div className="scenario-list-head">
                      <p className="scenario-subheading">
                        Affected synthetic riders ({sortedAffected.length})
                      </p>
                      {sortedAffected.length > 1 && (
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => {
                            scenarios.setSortBy(sortBy === "impact" ? "person" : "impact");
                          }}
                        >
                          Sort: {sortBy === "impact" ? "impact" : "ID"}
                        </button>
                      )}
                    </div>
                    {sortedAffected.length === 0 ? (
                      <p className="fact-note">No assigned riders affected.</p>
                    ) : (
                      <ul className="scenario-list">
                        {sortedAffected.slice(0, 40).map((outcome) => (
                          <RiderRow
                            key={outcome.demand.demandId}
                            outcome={outcome}
                            selected={outcome.demand.demandId === selectedDemandId}
                            onSelect={() => {
                              onSelectOutcome(outcome.demand.demandId);
                            }}
                          />
                        ))}
                      </ul>
                    )}
                  </section>
                </>
              )}

              <fieldset>
                <legend>Reproduce & export</legend>
                <p className="fact-note">
                  Digest: <code>{result.canonicalKey}</code> · local files only, no server.
                </p>
                <div className="scenario-io-actions">
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      const json = scenarios.exportJson();
                      if (json) {
                        downloadFile(`${result.canonicalKey}.json`, json, "application/json");
                      }
                    }}
                  >
                    Export JSON
                  </button>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      const csv = scenarios.exportCsv();
                      if (csv) {
                        downloadFile(`${result.canonicalKey}.csv`, csv, "text/csv;charset=utf-8");
                      }
                    }}
                  >
                    Export CSV
                  </button>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      fileInputRef.current?.click();
                    }}
                  >
                    Import JSON
                  </button>
                </div>
              </fieldset>
            </>
          )}

          {!result && (
            <div className="scenario-io-actions">
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  fileInputRef.current?.click();
                }}
              >
                Import scenario JSON
              </button>
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            aria-label="Import scenario JSON file"
            className="visually-hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              void file.text().then((text) => {
                scenarios.importJson(text);
              });
            }}
          />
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
  const wfh = outcome.partition === "removed_demand";
  const badge = wfh
    ? "WFH"
    : lost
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
        <span className="scenario-delta" data-sign={lost ? "neg" : wfh ? "zero" : "pos"}>
          {badge}
        </span>
      </button>
    </li>
  );
}
