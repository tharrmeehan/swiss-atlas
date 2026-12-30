import type { FeatureCollection } from "geojson";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Encoding } from "../features/mobility/encoding";
import type { Playback, PlaybackDelay } from "../features/mobility/playback";
import { useView } from "../features/mobility/ui/useView";
import type { Population } from "../features/population/model";
import { usePopulation } from "../features/population/ui/usePopulation";
import { createRunGuard } from "../features/scenarios/engine/households";
import {
  importScenarioJson,
  serializeOutcomesCsv,
  serializeScenarioBundle,
} from "../features/scenarios/engine/io";
import {
  buildPilotBaseline,
  PILOT_DEFAULT_DATE,
  PILOT_DEFAULT_SEED,
  type PilotBaseline,
} from "../features/scenarios/engine/pilot";
import {
  PILOT_CLOSABLE_EDGES,
  PILOT_ROAD_GRAPH,
  roadComparisonFeatures,
  runPilotRoadClosure,
  type PilotRoadOutcome,
  type PilotRoadScenarioResult,
} from "../features/scenarios/engine/pilotRoads";
import {
  runScenario,
  type PairedOutcome,
  type ScenarioResult,
} from "../features/scenarios/engine/replan";
import {
  parseTripInstanceId,
  type Intervention,
  type ScenarioDefinition,
} from "../features/scenarios/engine/schema";
import { comparisonFeatures, type CompareMode } from "../features/scenarios/rendering/comparison";

export type ScenarioEditKind = Intervention["kind"];
export type RiderSortOrder = "impact" | "person";

export type ScenariosController = {
  readonly baseline: PilotBaseline | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly importStatus: string | null;
  readonly title: string;
  readonly editKind: ScenarioEditKind;
  readonly selectedServiceId: string | null;
  readonly delayMinutes: number;
  readonly holdStopSequence: number;
  readonly selectedEdgeKey: string;
  readonly closureStart: string;
  readonly closureEnd: string;
  readonly result: ScenarioResult | null;
  readonly roadResult: PilotRoadScenarioResult | null;
  readonly stale: boolean;
  readonly compareMode: CompareMode;
  readonly sortBy: RiderSortOrder;
  readonly selectedDemandId: string | null;
  readonly selectedOutcome: PairedOutcome | null;
  readonly selectedRoadDemandId: string | null;
  readonly selectedRoadOutcome: PilotRoadOutcome | null;
  readonly comparison: FeatureCollection | null;
  readonly comparisonColor: string | null;
  readonly setTitle: (value: string) => void;
  readonly setEditKind: (kind: ScenarioEditKind) => void;
  readonly selectService: (tripInstanceId: string) => void;
  readonly setDelayMinutes: (minutes: number) => void;
  readonly setHoldStopSequence: (seq: number) => void;
  readonly selectEdge: (edgeKey: string) => void;
  readonly setClosureStart: (hhmm: string) => void;
  readonly setClosureEnd: (hhmm: string) => void;
  readonly setSortBy: (order: RiderSortOrder) => void;
  readonly run: () => void;
  readonly reset: () => void;
  readonly setCompareMode: (mode: CompareMode) => void;
  readonly selectOutcome: (demandId: string | null) => void;
  readonly selectRoadOutcome: (demandId: string | null) => void;
  readonly exportJson: () => string | null;
  readonly exportCsv: () => string | null;
  readonly importJson: (text: string) => boolean;
};

const DEFAULT_EDGE_KEY = PILOT_CLOSABLE_EDGES[0]?.edgeKey ?? "pilot:a1-baregg:eb";

function parseHHMMToSeconds(hhmm: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 29 || m < 0 || m > 59) {
    return null;
  }
  return h * 3600 + m * 60;
}

function secondsToHHMM(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/**
 * Coordinates Scenario Lab's frozen baseline, all three P0 interventions (cancel, delay, directed
 * road closure), non-mutating playback overrides, JSON/CSV round trip and map comparison routes.
 */
export function useScenarios(query: {
  open: boolean;
  playback: Playback;
  population: Population;
  encoding: Encoding;
}): ScenariosController {
  const { open, playback, population, encoding } = query;
  const manifest = useView(playback, (view) => view.manifest);
  const calendar = useView(playback, (view) => view.calendar);
  const railState = useView(playback, (view) => view.modes.rail);
  const popStatus = usePopulation(population, (view) => view.status);

  useEffect(() => {
    if (open) population.open();
  }, [open, population]);

  const rail = railState === "ready" ? playback.timetable("rail") : undefined;
  const records = popStatus === "ready" ? population.loaded?.records : undefined;

  const baseline = useMemo<PilotBaseline | null>(() => {
    if (!open || !rail || !calendar || !manifest || !records) return null;
    return buildPilotBaseline(rail, calendar, records, manifest.feedVersion, PILOT_DEFAULT_DATE, {
      firstDate: manifest.firstDate,
      lastDate: manifest.lastDate,
    });
  }, [open, rail, calendar, manifest, records]);

  const guard = useMemo(() => createRunGuard(), []);
  const [title, setTitleState] = useState("");
  const [editKind, setEditKindState] = useState<ScenarioEditKind>("cancel_trip");
  const [selectedServiceId, setSelectedServiceId] = useState<string | null>(null);
  const [delayMinutes, setDelayMinutesState] = useState(10);
  const [holdStopSequence, setHoldStopSequenceState] = useState(0);
  const [selectedEdgeKey, setSelectedEdgeKey] = useState(DEFAULT_EDGE_KEY);
  const [closureStart, setClosureStartState] = useState("08:00");
  const [closureEnd, setClosureEndState] = useState("08:30");

  const [result, setResult] = useState<ScenarioResult | null>(null);
  const [roadResult, setRoadResult] = useState<PilotRoadScenarioResult | null>(null);
  const [stale, setStale] = useState(false);
  const [compareMode, setCompareMode] = useState<CompareMode>("difference");
  const [sortBy, setSortBy] = useState<RiderSortOrder>("impact");
  const [selectedDemandId, setSelectedDemandId] = useState<string | null>(null);
  const [selectedRoadDemandId, setSelectedRoadDemandId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [importStatus, setImportStatus] = useState<string | null>(null);

  const effectiveServiceId =
    selectedServiceId ?? baseline?.suggestedService?.tripInstanceId ?? null;

  const markDraftEdited = useCallback(() => {
    setError(null);
    setImportStatus(null);
    if (result || roadResult) setStale(true);
  }, [result, roadResult]);

  const setTitle = useCallback((value: string) => {
    setTitleState(value);
  }, []);

  const setEditKind = useCallback(
    (kind: ScenarioEditKind) => {
      setEditKindState(kind);
      markDraftEdited();
    },
    [markDraftEdited],
  );

  const selectService = useCallback(
    (tripInstanceId: string) => {
      setSelectedServiceId(tripInstanceId);
      setHoldStopSequenceState(0);
      markDraftEdited();
    },
    [markDraftEdited],
  );

  const setDelayMinutes = useCallback(
    (minutes: number) => {
      setDelayMinutesState(minutes);
      markDraftEdited();
    },
    [markDraftEdited],
  );

  const setHoldStopSequence = useCallback(
    (seq: number) => {
      setHoldStopSequenceState(seq);
      markDraftEdited();
    },
    [markDraftEdited],
  );

  const selectEdge = useCallback(
    (edgeKey: string) => {
      setSelectedEdgeKey(edgeKey);
      markDraftEdited();
    },
    [markDraftEdited],
  );

  const setClosureStart = useCallback(
    (hhmm: string) => {
      setClosureStartState(hhmm);
      markDraftEdited();
    },
    [markDraftEdited],
  );

  const setClosureEnd = useCallback(
    (hhmm: string) => {
      setClosureEndState(hhmm);
      markDraftEdited();
    },
    [markDraftEdited],
  );

  const executeDefinition = useCallback(
    (definition: ScenarioDefinition) => {
      if (!baseline) return false;
      const token = guard.begin();
      const outcome = runScenario(baseline, definition);
      if (!guard.isCurrent(token)) return false;
      if (!outcome.ok) {
        setError(
          outcome.issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join("; "),
        );
        return false;
      }

      const roadEdit = definition.interventions.find((e) => e.kind === "close_road");
      let nextRoadResult: PilotRoadScenarioResult | null = null;
      if (roadEdit) {
        try {
          nextRoadResult = runPilotRoadClosure({
            id: roadEdit.id,
            edgeKey: roadEdit.edgeKey,
            startSeconds: roadEdit.startSeconds,
            endSeconds: roadEdit.endSeconds,
          });
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
          return false;
        }
      }

      setError(null);
      setResult(nextRoadResult ? { ...outcome, edgeDeltas: nextRoadResult.edgeDeltas } : outcome);
      setRoadResult(nextRoadResult);
      setStale(false);
      setCompareMode("difference");
      if (nextRoadResult) {
        setSelectedDemandId(null);
        setSelectedRoadDemandId(nextRoadResult.affectedOutcomes[0]?.demand.demandId ?? null);
      } else {
        setSelectedRoadDemandId(null);
        const first = outcome.affectedOutcomes[0] ?? null;
        setSelectedDemandId(first?.demand.demandId ?? null);
      }
      return true;
    },
    [baseline, guard],
  );

  const run = useCallback(() => {
    if (!baseline) return;
    setImportStatus(null);

    if (editKind === "close_road") {
      const startSeconds = parseHHMMToSeconds(closureStart);
      const endSeconds = parseHHMMToSeconds(closureEnd);
      if (startSeconds === null || endSeconds === null) {
        setError("Closure start and end must be valid HH:MM times.");
        return;
      }
      if (endSeconds <= startSeconds) {
        setError("Closure end time must be strictly after start time.");
        return;
      }
      const edge = PILOT_ROAD_GRAPH.edges.get(selectedEdgeKey);
      executeDefinition({
        schemaVersion: 1,
        baselineId: baseline.baselineId,
        serviceDate: baseline.serviceDate,
        timeZone: "Europe/Zurich",
        noticePolicy: "advance",
        seed: PILOT_DEFAULT_SEED,
        title:
          title.trim() || `Close ${edge?.name ?? selectedEdgeKey} (${closureStart}–${closureEnd})`,
        interventions: [
          {
            id: "edit-01",
            kind: "close_road",
            edgeKey: selectedEdgeKey,
            startSeconds,
            endSeconds,
          },
        ],
      });
      return;
    }

    if (!effectiveServiceId) return;
    const target = baseline.services.find((s) => s.tripInstanceId === effectiveServiceId);

    if (editKind === "delay_trip") {
      if (!Number.isInteger(delayMinutes) || delayMinutes < 1 || delayMinutes > 360) {
        setError("Delay must be a whole number between 1 and 360 minutes.");
        return;
      }
      executeDefinition({
        schemaVersion: 1,
        baselineId: baseline.baselineId,
        serviceDate: baseline.serviceDate,
        timeZone: "Europe/Zurich",
        noticePolicy: "advance",
        seed: PILOT_DEFAULT_SEED,
        title:
          title.trim() ||
          (target
            ? `Delay ${target.routeName} (${target.headsign}) +${delayMinutes} min`
            : `Delay departure +${delayMinutes} min`),
        interventions: [
          {
            id: "edit-01",
            kind: "delay_trip",
            tripInstanceId: effectiveServiceId,
            fromStopSequence: holdStopSequence,
            delaySeconds: delayMinutes * 60,
          },
        ],
      });
      return;
    }

    executeDefinition({
      schemaVersion: 1,
      baselineId: baseline.baselineId,
      serviceDate: baseline.serviceDate,
      timeZone: "Europe/Zurich",
      noticePolicy: "advance",
      seed: PILOT_DEFAULT_SEED,
      title:
        title.trim() ||
        (target ? `Cancel ${target.routeName} (${target.headsign})` : "Cancel departure"),
      interventions: [{ id: "edit-01", kind: "cancel_trip", tripInstanceId: effectiveServiceId }],
    });
  }, [
    baseline,
    editKind,
    closureStart,
    closureEnd,
    selectedEdgeKey,
    title,
    effectiveServiceId,
    delayMinutes,
    holdStopSequence,
    executeDefinition,
  ]);

  const reset = useCallback(() => {
    guard.invalidate();
    setResult(null);
    setRoadResult(null);
    setStale(false);
    setSelectedDemandId(null);
    setSelectedRoadDemandId(null);
    setCompareMode("difference");
    setError(null);
    setImportStatus(null);
    playback.setCanceled(null);
    playback.setDelays(null);
  }, [guard, playback]);

  const exportJson = useCallback(
    () => (result ? serializeScenarioBundle(result, roadResult) : null),
    [result, roadResult],
  );

  const exportCsv = useCallback(
    () => (result ? serializeOutcomesCsv(result, roadResult) : null),
    [result, roadResult],
  );

  const importJson = useCallback(
    (text: string): boolean => {
      if (!baseline) return false;
      const validated = importScenarioJson(text, baseline.context);
      if (!validated.ok) {
        setError(
          `Import rejected: ${validated.issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join("; ")}`,
        );
        setImportStatus(null);
        return false;
      }
      const scen = validated.scenario;
      setTitleState(scen.title ?? "");
      const first = scen.interventions[0];
      if (first) {
        setEditKindState(first.kind);
        if (first.kind === "cancel_trip") {
          setSelectedServiceId(first.tripInstanceId);
          setHoldStopSequenceState(0);
        } else if (first.kind === "delay_trip") {
          setSelectedServiceId(first.tripInstanceId);
          setDelayMinutesState(Math.max(1, Math.round(first.delaySeconds / 60)));
          setHoldStopSequenceState(first.fromStopSequence);
        } else {
          setSelectedEdgeKey(first.edgeKey);
          setClosureStartState(secondsToHHMM(first.startSeconds));
          setClosureEndState(secondsToHHMM(first.endSeconds));
        }
      }
      const ok = executeDefinition(scen);
      if (ok) {
        setImportStatus(`Imported and reproduced scenario ${validated.canonicalKey}.`);
      }
      return ok;
    },
    [baseline, executeDefinition],
  );

  // Apply or clear non-mutating canceled-trip & delayed-trip overrides in Playback.
  useEffect(() => {
    if (!open || !result || compareMode === "baseline" || !calendar) {
      playback.setCanceled(null);
      playback.setDelays(null);
      return;
    }
    const keys = new Set<string>();
    for (const id of result.canceledTripInstanceIds) {
      const parsed = parseTripInstanceId(id);
      if (!parsed) continue;
      const day = calendar.dayIndex(parsed.serviceDate);
      if (day !== null) keys.add(`${parsed.mode}:${parsed.trip}:${day}`);
    }
    const delays = new Map<string, PlaybackDelay>();
    for (const [id, spec] of result.delayedTrips) {
      const parsed = parseTripInstanceId(id);
      if (!parsed) continue;
      const day = calendar.dayIndex(parsed.serviceDate);
      if (day !== null) {
        delays.set(`${parsed.mode}:${parsed.trip}:${day}`, {
          mode: parsed.mode,
          trip: parsed.trip,
          day,
          fromStopSequence: spec.fromStopSequence,
          delaySeconds: spec.delaySeconds,
        });
      }
    }
    playback.setCanceled(keys.size > 0 ? keys : null);
    playback.setDelays(delays.size > 0 ? delays : null);
    return () => {
      playback.setCanceled(null);
      playback.setDelays(null);
    };
  }, [open, result, compareMode, calendar, playback]);

  const selectedOutcome = useMemo(
    () =>
      result && selectedDemandId
        ? (result.outcomes.find((o) => o.demand.demandId === selectedDemandId) ?? null)
        : null,
    [result, selectedDemandId],
  );

  const selectedRoadOutcome = useMemo(
    () =>
      roadResult && selectedRoadDemandId
        ? (roadResult.outcomes.find((o) => o.demand.demandId === selectedRoadDemandId) ?? null)
        : null,
    [roadResult, selectedRoadDemandId],
  );

  const comparison = useMemo(() => {
    if (!open) return null;
    if (roadResult) {
      return roadComparisonFeatures(selectedRoadOutcome, roadResult.closedEdge, compareMode);
    }
    if (editKind === "close_road") {
      const previewEdge = PILOT_ROAD_GRAPH.edges.get(selectedEdgeKey);
      return previewEdge ? roadComparisonFeatures(null, previewEdge, "difference") : null;
    }
    if (!rail || !selectedOutcome) return null;
    return comparisonFeatures(
      rail,
      selectedOutcome.baseline,
      selectedOutcome.scenario,
      compareMode,
    );
  }, [
    open,
    roadResult,
    selectedRoadOutcome,
    editKind,
    selectedEdgeKey,
    rail,
    selectedOutcome,
    compareMode,
  ]);

  const comparisonColor = useMemo(() => {
    if (!open) return null;
    if (roadResult || editKind === "close_road") return "#c4512b";
    if (!selectedOutcome) return null;
    const active = compareMode === "baseline" ? selectedOutcome.baseline : selectedOutcome.scenario;
    const firstLeg = active?.legs[0];
    return firstLeg ? encoding.way(firstLeg.route, "rail") : null;
  }, [open, roadResult, editKind, selectedOutcome, compareMode, encoding]);

  const loading = open && baseline === null && popStatus !== "failed" && railState !== "failed";
  const effectiveError =
    error ??
    (open && popStatus === "failed"
      ? "The synthetic population could not be loaded."
      : open && railState === "failed"
        ? "The rail timetable could not be loaded."
        : null);

  return {
    baseline,
    loading,
    error: effectiveError,
    importStatus,
    title,
    editKind,
    selectedServiceId: effectiveServiceId,
    delayMinutes,
    holdStopSequence,
    selectedEdgeKey,
    closureStart,
    closureEnd,
    result,
    roadResult,
    stale,
    compareMode,
    sortBy,
    selectedDemandId,
    selectedOutcome,
    selectedRoadDemandId,
    selectedRoadOutcome,
    comparison,
    comparisonColor,
    setTitle,
    setEditKind,
    selectService,
    setDelayMinutes,
    setHoldStopSequence,
    selectEdge,
    setClosureStart,
    setClosureEnd,
    setSortBy,
    run,
    reset,
    setCompareMode,
    selectOutcome: setSelectedDemandId,
    selectRoadOutcome: setSelectedRoadDemandId,
    exportJson,
    exportCsv,
    importJson,
  };
}
