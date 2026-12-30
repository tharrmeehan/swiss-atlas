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
  PILOT_CORRIDORS,
  PILOT_DEFAULT_DATE,
  PILOT_DEFAULT_SEED,
  PILOT_SCOPE,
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

type DraftSnapshot = {
  readonly title: string;
  readonly editKind: ScenarioEditKind;
  readonly selectedServiceId: string | null;
  readonly delayMinutes: number;
  readonly holdStopSequence: number;
  readonly extraShiftMinutes: number;
  readonly wfhPercent: number;
  readonly selectedEdgeKey: string;
  readonly closureStart: string;
  readonly closureEnd: string;
  readonly queuedInterventions: readonly Intervention[];
};

export type ScenariosController = {
  readonly corridorScope: string;
  readonly baseline: PilotBaseline | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly importStatus: string | null;
  readonly title: string;
  readonly editKind: ScenarioEditKind;
  readonly selectedServiceId: string | null;
  readonly delayMinutes: number;
  readonly holdStopSequence: number;
  readonly extraShiftMinutes: number;
  readonly wfhPercent: number;
  readonly selectedEdgeKey: string;
  readonly closureStart: string;
  readonly closureEnd: string;
  readonly queuedInterventions: readonly Intervention[];
  readonly canUndo: boolean;
  readonly canRedo: boolean;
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
  readonly setCorridorScope: (scope: string) => void;
  readonly setTitle: (value: string) => void;
  readonly setEditKind: (kind: ScenarioEditKind) => void;
  readonly selectService: (tripInstanceId: string) => void;
  readonly setDelayMinutes: (minutes: number) => void;
  readonly setHoldStopSequence: (seq: number) => void;
  readonly setExtraShiftMinutes: (minutes: number) => void;
  readonly setWfhPercent: (percent: number) => void;
  readonly selectEdge: (edgeKey: string) => void;
  readonly setClosureStart: (hhmm: string) => void;
  readonly setClosureEnd: (hhmm: string) => void;
  readonly addCurrentToQueue: () => void;
  readonly removeQueuedIntervention: (id: string) => void;
  readonly undo: () => void;
  readonly redo: () => void;
  readonly duplicateDraft: () => void;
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

function initialDraft(): DraftSnapshot {
  return {
    title: "",
    editKind: "cancel_trip",
    selectedServiceId: null,
    delayMinutes: 10,
    holdStopSequence: 0,
    extraShiftMinutes: 5,
    wfhPercent: 25,
    selectedEdgeKey: DEFAULT_EDGE_KEY,
    closureStart: "08:00",
    closureEnd: "08:30",
    queuedInterventions: [],
  };
}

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
 * Coordinates Scenario Lab's frozen baseline (two selectable pilot corridors), all P0 & P1
 * interventions, combined-edit history (undo/redo/duplicate), non-mutating playback overrides,
 * JSON/CSV round trip and map comparison routes.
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

  const [corridorScope, setCorridorScopeState] = useState<string>(PILOT_SCOPE);
  const corridor = PILOT_CORRIDORS.find((c) => c.scope === corridorScope) ?? PILOT_CORRIDORS[0];

  const baseline = useMemo<PilotBaseline | null>(() => {
    if (!open || !rail || !calendar || !manifest || !records || !corridor) return null;
    return buildPilotBaseline(rail, calendar, records, manifest.feedVersion, PILOT_DEFAULT_DATE, {
      communes: corridor.communes,
      interchangeStops: corridor.interchangeStops,
      scope: corridor.scope,
      firstDate: manifest.firstDate,
      lastDate: manifest.lastDate,
    });
  }, [open, rail, calendar, manifest, records, corridor]);

  const guard = useMemo(() => createRunGuard(), []);
  const [draft, setDraft] = useState<DraftSnapshot>(initialDraft);
  const [past, setPast] = useState<readonly DraftSnapshot[]>([]);
  const [future, setFuture] = useState<readonly DraftSnapshot[]>([]);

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
    draft.selectedServiceId ?? baseline?.suggestedService?.tripInstanceId ?? null;

  const updateDraft = useCallback(
    (updater: (prev: DraftSnapshot) => DraftSnapshot, markStale = true) => {
      setError(null);
      setImportStatus(null);
      setDraft((prev) => {
        const next = updater(prev);
        if (next === prev) return prev;
        setPast((h) => [...h.slice(-24), prev]);
        setFuture([]);
        return next;
      });
      if (markStale && (result || roadResult)) setStale(true);
    },
    [result, roadResult],
  );

  const setCorridorScope = useCallback(
    (scope: string) => {
      guard.invalidate();
      setCorridorScopeState(scope);
      setDraft(initialDraft());
      setPast([]);
      setFuture([]);
      setResult(null);
      setRoadResult(null);
      setStale(false);
      setSelectedDemandId(null);
      setSelectedRoadDemandId(null);
      setError(null);
      setImportStatus(null);
      playback.setCanceled(null);
      playback.setDelays(null);
    },
    [guard, playback],
  );

  const setTitle = useCallback(
    (value: string) => {
      updateDraft((prev) => ({ ...prev, title: value }), false);
    },
    [updateDraft],
  );

  const setEditKind = useCallback(
    (kind: ScenarioEditKind) => {
      updateDraft((prev) => ({ ...prev, editKind: kind }));
    },
    [updateDraft],
  );

  const selectService = useCallback(
    (tripInstanceId: string) => {
      updateDraft((prev) => ({ ...prev, selectedServiceId: tripInstanceId, holdStopSequence: 0 }));
    },
    [updateDraft],
  );

  const setDelayMinutes = useCallback(
    (minutes: number) => {
      updateDraft((prev) => ({ ...prev, delayMinutes: minutes }));
    },
    [updateDraft],
  );

  const setHoldStopSequence = useCallback(
    (seq: number) => {
      updateDraft((prev) => ({ ...prev, holdStopSequence: seq }));
    },
    [updateDraft],
  );

  const setExtraShiftMinutes = useCallback(
    (minutes: number) => {
      updateDraft((prev) => ({ ...prev, extraShiftMinutes: minutes }));
    },
    [updateDraft],
  );

  const setWfhPercent = useCallback(
    (percent: number) => {
      updateDraft((prev) => ({ ...prev, wfhPercent: percent }));
    },
    [updateDraft],
  );

  const selectEdge = useCallback(
    (edgeKey: string) => {
      updateDraft((prev) => ({ ...prev, selectedEdgeKey: edgeKey }));
    },
    [updateDraft],
  );

  const setClosureStart = useCallback(
    (hhmm: string) => {
      updateDraft((prev) => ({ ...prev, closureStart: hhmm }));
    },
    [updateDraft],
  );

  const setClosureEnd = useCallback(
    (hhmm: string) => {
      updateDraft((prev) => ({ ...prev, closureEnd: hhmm }));
    },
    [updateDraft],
  );

  const buildCurrentEdit = useCallback(
    (id: string): { ok: true; edit: Intervention } | { ok: false; message: string } => {
      if (draft.editKind === "close_road") {
        const startSeconds = parseHHMMToSeconds(draft.closureStart);
        const endSeconds = parseHHMMToSeconds(draft.closureEnd);
        if (startSeconds === null || endSeconds === null) {
          return { ok: false, message: "Closure start and end must be valid HH:MM times." };
        }
        if (endSeconds <= startSeconds) {
          return { ok: false, message: "Closure end time must be strictly after start time." };
        }
        return {
          ok: true,
          edit: {
            id,
            kind: "close_road",
            edgeKey: draft.selectedEdgeKey,
            startSeconds,
            endSeconds,
          },
        };
      }
      if (draft.editKind === "reduce_commute_demand") {
        if (!Number.isFinite(draft.wfhPercent) || draft.wfhPercent <= 0 || draft.wfhPercent > 100) {
          return { ok: false, message: "Work-from-home share must be between 1% and 100%." };
        }
        return {
          ok: true,
          edit: {
            id,
            kind: "reduce_commute_demand",
            fraction: Number((draft.wfhPercent / 100).toFixed(4)),
            purposeFilter: "work",
          },
        };
      }
      if (!effectiveServiceId) {
        return { ok: false, message: "Select a scheduled departure first." };
      }
      if (draft.editKind === "delay_trip") {
        if (
          !Number.isInteger(draft.delayMinutes) ||
          draft.delayMinutes < 1 ||
          draft.delayMinutes > 360
        ) {
          return { ok: false, message: "Delay must be a whole number between 1 and 360 minutes." };
        }
        return {
          ok: true,
          edit: {
            id,
            kind: "delay_trip",
            tripInstanceId: effectiveServiceId,
            fromStopSequence: draft.holdStopSequence,
            delaySeconds: draft.delayMinutes * 60,
          },
        };
      }
      if (draft.editKind === "add_trip") {
        if (
          !Number.isInteger(draft.extraShiftMinutes) ||
          draft.extraShiftMinutes === 0 ||
          Math.abs(draft.extraShiftMinutes) > 360
        ) {
          return {
            ok: false,
            message: "Extra departure offset must be a non-zero integer within ±360 minutes.",
          };
        }
        const sign =
          draft.extraShiftMinutes > 0
            ? `+${draft.extraShiftMinutes}m`
            : `${draft.extraShiftMinutes}m`;
        return {
          ok: true,
          edit: {
            id,
            kind: "add_trip",
            templateTripInstanceId: effectiveServiceId,
            newTripInstanceId: `hyp:${effectiveServiceId}:${sign}`,
            departureShiftSeconds: draft.extraShiftMinutes * 60,
            label: `Hypothetical ${sign}`,
          },
        };
      }
      return {
        ok: true,
        edit: {
          id,
          kind: "cancel_trip",
          tripInstanceId: effectiveServiceId,
        },
      };
    },
    [draft, effectiveServiceId],
  );

  const addCurrentToQueue = useCallback(() => {
    const nextId = `edit-${String(draft.queuedInterventions.length + 1).padStart(2, "0")}`;
    const built = buildCurrentEdit(nextId);
    if (!built.ok) {
      setError(built.message);
      return;
    }
    updateDraft((prev) => ({
      ...prev,
      queuedInterventions: [...prev.queuedInterventions, built.edit],
    }));
  }, [draft.queuedInterventions.length, buildCurrentEdit, updateDraft]);

  const removeQueuedIntervention = useCallback(
    (id: string) => {
      updateDraft((prev) => ({
        ...prev,
        queuedInterventions: prev.queuedInterventions.filter((item) => item.id !== id),
      }));
    },
    [updateDraft],
  );

  const undo = useCallback(() => {
    setPast((prevPast) => {
      const previous = prevPast.at(-1);
      if (!previous) return prevPast;
      setFuture((f) => [draft, ...f]);
      setDraft(previous);
      setError(null);
      if (result || roadResult) setStale(true);
      return prevPast.slice(0, -1);
    });
  }, [draft, result, roadResult]);

  const redo = useCallback(() => {
    setFuture((prevFuture) => {
      const next = prevFuture[0];
      if (!next) return prevFuture;
      setPast((p) => [...p, draft]);
      setDraft(next);
      setError(null);
      if (result || roadResult) setStale(true);
      return prevFuture.slice(1);
    });
  }, [draft, result, roadResult]);

  const duplicateDraft = useCallback(() => {
    updateDraft(
      (prev) => ({
        ...prev,
        title: prev.title ? `${prev.title} (copy)` : "Scenario copy",
      }),
      false,
    );
    setImportStatus("Duplicated draft into a new copy.");
  }, [updateDraft]);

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
      if (nextRoadResult && definition.interventions.length === 1) {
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

    let interventions: readonly Intervention[];
    if (draft.queuedInterventions.length > 0) {
      interventions = draft.queuedInterventions;
    } else {
      const built = buildCurrentEdit("edit-01");
      if (!built.ok) {
        setError(built.message);
        return;
      }
      interventions = [built.edit];
    }

    const defaultTitle =
      interventions.length > 1
        ? `Combined scenario (${interventions.length} edits)`
        : draft.editKind === "close_road"
          ? `Close ${PILOT_ROAD_GRAPH.edges.get(draft.selectedEdgeKey)?.name ?? draft.selectedEdgeKey} (${draft.closureStart}–${draft.closureEnd})`
          : draft.editKind === "reduce_commute_demand"
            ? `Work from home (${draft.wfhPercent}%)`
            : draft.editKind === "add_trip"
              ? `Hypothetical extra departure (${draft.extraShiftMinutes > 0 ? "+" : ""}${draft.extraShiftMinutes} min)`
              : draft.editKind === "delay_trip"
                ? `Delay departure +${draft.delayMinutes} min`
                : "Cancel departure";

    executeDefinition({
      schemaVersion: 1,
      baselineId: baseline.baselineId,
      serviceDate: baseline.serviceDate,
      timeZone: "Europe/Zurich",
      noticePolicy: "advance",
      seed: PILOT_DEFAULT_SEED,
      title: draft.title.trim() || defaultTitle,
      interventions: [...interventions],
    });
  }, [baseline, draft, buildCurrentEdit, executeDefinition]);

  const reset = useCallback(() => {
    guard.invalidate();
    setDraft((prev) => ({ ...prev, queuedInterventions: [] }));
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
      const first = scen.interventions[0];
      setDraft((prev) => {
        const next: DraftSnapshot = {
          ...prev,
          title: scen.title ?? "",
          queuedInterventions: scen.interventions.length > 1 ? scen.interventions : [],
          ...(first ? { editKind: first.kind } : {}),
          ...(first?.kind === "cancel_trip"
            ? { selectedServiceId: first.tripInstanceId, holdStopSequence: 0 }
            : first?.kind === "delay_trip"
              ? {
                  selectedServiceId: first.tripInstanceId,
                  delayMinutes: Math.max(1, Math.round(first.delaySeconds / 60)),
                  holdStopSequence: first.fromStopSequence,
                }
              : first?.kind === "add_trip"
                ? {
                    selectedServiceId: first.templateTripInstanceId,
                    extraShiftMinutes: Math.round(first.departureShiftSeconds / 60),
                  }
                : first?.kind === "reduce_commute_demand"
                  ? { wfhPercent: Math.round(first.fraction * 100) }
                  : first?.kind === "close_road"
                    ? {
                        selectedEdgeKey: first.edgeKey,
                        closureStart: secondsToHHMM(first.startSeconds),
                        closureEnd: secondsToHHMM(first.endSeconds),
                      }
                    : {}),
        };
        return next;
      });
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
    if (roadResult && !selectedOutcome) {
      return roadComparisonFeatures(selectedRoadOutcome, roadResult.closedEdge, compareMode);
    }
    if (draft.editKind === "close_road" && !result) {
      const previewEdge = PILOT_ROAD_GRAPH.edges.get(draft.selectedEdgeKey);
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
    selectedOutcome,
    selectedRoadOutcome,
    draft.editKind,
    draft.selectedEdgeKey,
    result,
    rail,
    compareMode,
  ]);

  const comparisonColor = useMemo(() => {
    if (!open) return null;
    if ((roadResult && !selectedOutcome) || (draft.editKind === "close_road" && !result)) {
      return "#c4512b";
    }
    if (!selectedOutcome) return null;
    const active = compareMode === "baseline" ? selectedOutcome.baseline : selectedOutcome.scenario;
    const firstLeg = active?.legs[0];
    return firstLeg ? encoding.way(firstLeg.route, "rail") : null;
  }, [open, roadResult, selectedOutcome, draft.editKind, result, compareMode, encoding]);

  const loading = open && baseline === null && popStatus !== "failed" && railState !== "failed";
  const effectiveError =
    error ??
    (open && popStatus === "failed"
      ? "The synthetic population could not be loaded."
      : open && railState === "failed"
        ? "The rail timetable could not be loaded."
        : null);

  return {
    corridorScope,
    baseline,
    loading,
    error: effectiveError,
    importStatus,
    title: draft.title,
    editKind: draft.editKind,
    selectedServiceId: effectiveServiceId,
    delayMinutes: draft.delayMinutes,
    holdStopSequence: draft.holdStopSequence,
    extraShiftMinutes: draft.extraShiftMinutes,
    wfhPercent: draft.wfhPercent,
    selectedEdgeKey: draft.selectedEdgeKey,
    closureStart: draft.closureStart,
    closureEnd: draft.closureEnd,
    queuedInterventions: draft.queuedInterventions,
    canUndo: past.length > 0,
    canRedo: future.length > 0,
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
    setCorridorScope,
    setTitle,
    setEditKind,
    selectService,
    setDelayMinutes,
    setHoldStopSequence,
    setExtraShiftMinutes,
    setWfhPercent,
    selectEdge,
    setClosureStart,
    setClosureEnd,
    addCurrentToQueue,
    removeQueuedIntervention,
    undo,
    redo,
    duplicateDraft,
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
