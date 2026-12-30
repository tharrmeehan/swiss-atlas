import type { FeatureCollection } from "geojson";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Encoding } from "../features/mobility/encoding";
import type { Playback, PlaybackDelay } from "../features/mobility/playback";
import { useView } from "../features/mobility/ui/useView";
import type { Population } from "../features/population/model";
import { usePopulation } from "../features/population/ui/usePopulation";
import { createRunGuard } from "../features/scenarios/engine/households";
import {
  buildPilotBaseline,
  PILOT_DEFAULT_DATE,
  PILOT_DEFAULT_SEED,
  type PilotBaseline,
} from "../features/scenarios/engine/pilot";
import {
  runScenario,
  type PairedOutcome,
  type ScenarioResult,
} from "../features/scenarios/engine/replan";
import { parseTripInstanceId } from "../features/scenarios/engine/schema";
import { comparisonFeatures, type CompareMode } from "../features/scenarios/rendering/comparison";

export type ScenariosController = {
  readonly baseline: PilotBaseline | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly selectedServiceId: string | null;
  readonly result: ScenarioResult | null;
  readonly stale: boolean;
  readonly compareMode: CompareMode;
  readonly selectedDemandId: string | null;
  readonly selectedOutcome: PairedOutcome | null;
  readonly comparison: FeatureCollection | null;
  readonly comparisonColor: string | null;
  readonly selectService: (tripInstanceId: string) => void;
  readonly run: () => void;
  readonly reset: () => void;
  readonly setCompareMode: (mode: CompareMode) => void;
  readonly selectOutcome: (demandId: string | null) => void;
};

/**
 * Coordinates Scenario Lab's frozen baseline, scenario run, non-mutating playback overrides and
 * ghost/replacement comparison routes on the map.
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

  // Lazily load population.bin only when Scenario Lab is opened.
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
  const [selectedServiceId, setSelectedServiceId] = useState<string | null>(null);
  const [result, setResult] = useState<ScenarioResult | null>(null);
  const [stale, setStale] = useState(false);
  const [compareMode, setCompareMode] = useState<CompareMode>("difference");
  const [selectedDemandId, setSelectedDemandId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const effectiveServiceId =
    selectedServiceId ?? baseline?.suggestedService?.tripInstanceId ?? null;

  const selectService = useCallback(
    (tripInstanceId: string) => {
      setSelectedServiceId(tripInstanceId);
      setError(null);
      if (result) setStale(true);
    },
    [result],
  );

  const run = useCallback(() => {
    if (!baseline || !effectiveServiceId) return;
    const token = guard.begin();
    const target = baseline.services.find((s) => s.tripInstanceId === effectiveServiceId);
    const outcome = runScenario(baseline, {
      schemaVersion: 1,
      baselineId: baseline.baselineId,
      serviceDate: baseline.serviceDate,
      timeZone: "Europe/Zurich",
      noticePolicy: "advance",
      seed: PILOT_DEFAULT_SEED,
      title: target ? `Cancel ${target.routeName} (${target.headsign})` : "Cancel departure",
      interventions: [{ id: "edit-01", kind: "cancel_trip", tripInstanceId: effectiveServiceId }],
    });
    if (!guard.isCurrent(token)) return;
    if (!outcome.ok) {
      setError(outcome.issues.map((i) => i.message).join("; "));
      return;
    }
    setError(null);
    setResult(outcome);
    setStale(false);
    setCompareMode("difference");
    // Show the first directly affected commuter with a changed outcome immediately.
    const first = outcome.affectedOutcomes[0] ?? null;
    setSelectedDemandId(first?.demand.demandId ?? null);
  }, [baseline, effectiveServiceId, guard]);

  const reset = useCallback(() => {
    guard.invalidate();
    setResult(null);
    setStale(false);
    setSelectedDemandId(null);
    setCompareMode("difference");
    setError(null);
    playback.setCanceled(null);
    playback.setDelays(null);
  }, [guard, playback]);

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

  const comparison = useMemo(() => {
    if (!open || !rail || !selectedOutcome) return null;
    return comparisonFeatures(
      rail,
      selectedOutcome.baseline,
      selectedOutcome.scenario,
      compareMode,
    );
  }, [open, rail, selectedOutcome, compareMode]);

  const comparisonColor = useMemo(() => {
    if (!open || !selectedOutcome) return null;
    const active = compareMode === "baseline" ? selectedOutcome.baseline : selectedOutcome.scenario;
    const firstLeg = active?.legs[0];
    return firstLeg ? encoding.way(firstLeg.route, "rail") : null;
  }, [open, selectedOutcome, compareMode, encoding]);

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
    selectedServiceId: effectiveServiceId,
    result,
    stale,
    compareMode,
    selectedDemandId,
    selectedOutcome,
    comparison,
    comparisonColor,
    selectService,
    run,
    reset,
    setCompareMode,
    selectOutcome: setSelectedDemandId,
  };
}
