import type { FeatureCollection } from "geojson";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Atlas } from "../domain/atlas";
import type { EmissionRegister } from "../domain/contracts";
import { dataUrl } from "../domain/load";
import { parseImpact } from "../features/impact/data/document";
import { loadEmissionRegister } from "../features/impact/data/load";
import type { Budget } from "../features/impact/engine/access";
import {
  checkReach,
  checkTrips,
  type Experiment,
  type ImpactDataset,
  type PairedTrip,
  type Place,
  type ReachData,
} from "../features/impact/engine/dataset";
import { buildLedger, type Ledger } from "../features/impact/engine/footprint";
import type { PathAnswer, ReachAnswer, ReachRequest } from "../features/impact/engine/host";
import {
  footprintRows,
  reachRows,
  toCsv,
  toManifest,
  travelerRows,
  type Filters,
  type ImpactView,
} from "../features/impact/engine/metrics";
import {
  defaultDeparture,
  departureAt,
  numberOf,
  pilotTrips,
  stationId,
  supported,
  supplyEdits,
} from "../features/impact/engine/pilot";
import { HORIZON_S, type SupplyEdits } from "../features/impact/engine/reach";
import { startReach, type ReachService } from "../features/impact/engine/remote";
import { impactPoints } from "../features/impact/rendering/points";
import { inCohort, select } from "../features/impact/engine/travelers";
import type { Encoding } from "../features/mobility/encoding";
import type { Playback } from "../features/mobility/playback";
import { useView } from "../features/mobility/ui/useView";
import { PILOT_CORRIDORS } from "../features/scenarios/engine/pilot";
import { fnv1aHex } from "../features/scenarios/engine/schema";
import { DEFAULT_MIN_TRANSFER_S, formatHHMM } from "../features/scenarios/engine/transit";
import { comparisonFeatures } from "../features/scenarios/rendering/comparison";
import type { ScenariosController } from "./useScenarios";

/** Whether there is a run to analyse, and if not, why. Old numbers are never shown instead. */
export type ImpactStatus = "ready" | "none" | "stale" | "unsupported";

export type Loaded<T> =
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly message: string }
  | { readonly state: "ready"; readonly data: T };

export type ImpactController = {
  readonly active: boolean;
  readonly kind: "pilot" | "example";
  readonly status: ImpactStatus;
  readonly view: ImpactView;
  readonly budget: Budget;
  readonly filters: Filters;
  readonly experiment: Experiment | null;
  /** Everything has arrived or failed. Before that, the id of the experiment is not final. */
  readonly settled: boolean;
  /** Whether the scenario changes any train. Working from home does not. */
  readonly changesTrains: boolean;
  readonly origins: readonly Place[];
  readonly reach: Loaded<ReachData>;
  readonly trips: readonly PairedTrip[];
  readonly register: Loaded<EmissionRegister>;
  readonly ledger: Ledger | null;
  readonly edits: SupplyEdits | null;
  /** Local time of the requested departure, and whether the visitor chose it. */
  readonly departure: { readonly time: string; readonly chosen: boolean } | null;
  readonly closesRoad: boolean;
  /** What the scenario does to which train, for people to read. */
  readonly changes: readonly string[];
  readonly originId: string | null;
  readonly evidence: boolean;
  readonly destinationId: string | null;
  readonly demandId: string | null;
  readonly path: Loaded<PathAnswer> | null;
  /** Grows when something was chosen in a list, whose details then take the focus. */
  readonly announced: number;
  readonly points: FeatureCollection | null;
  readonly comparison: FeatureCollection | null;
  readonly comparisonColor: string | null;
  readonly open: () => void;
  readonly close: () => void;
  readonly showExample: (on: boolean) => void;
  readonly setView: (view: ImpactView) => void;
  readonly setBudget: (budget: Budget) => void;
  readonly setFilters: (change: Filters) => void;
  /** `HH:MM`, or `null` for the departure of the changed train. */
  readonly setDeparture: (time: string | null) => void;
  readonly selectOrigin: (id: string | null) => void;
  readonly showEvidence: () => void;
  readonly selectDestination: (id: string) => void;
  readonly selectTrip: (demandId: string) => void;
  /** One step back, to what was selected before. */
  readonly back: () => void;
  /** A click on a station of the map. Tells whether it meant this analysis. */
  readonly pick: (id: string) => boolean;
  readonly retry: () => void;
  readonly exportCsv: () => { name: string; text: string } | null;
  readonly exportManifest: () => { name: string; text: string } | null;
};

type Selected = {
  readonly originId: string | null;
  readonly evidence: boolean;
  readonly destinationId: string | null;
  readonly demandId: string | null;
};
const NOTHING: Selected = { originId: null, evidence: false, destinationId: null, demandId: null };

/** An answer with the question it belongs to. It counts only while the same question is asked. */
type Answered<T> = { readonly key: string } & (
  | { readonly data: T; readonly message?: never }
  | { readonly message: string; readonly data?: never }
);

const answerFor = <T>(answer: Answered<T> | null, key: string): Loaded<T> =>
  answer?.key !== key
    ? { state: "loading" }
    : answer.data === undefined
      ? { state: "failed", message: answer.message ?? "" }
      : { state: "ready", data: answer.data };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const LOADING = { state: "loading" } as const;
/** How the searches ride. Stated in every export. */
const PROFILE: Experiment["profile"] = {
  id: "rail-station-to-station-v1",
  label: "Scheduled trains, from station to station",
  modes: ["rail"],
  horizonSeconds: HORIZON_S,
  minTransferSeconds: DEFAULT_MIN_TRANSFER_S,
  maxTransfers: "unlimited",
  access: "None: from the platform to the platform, without walks to or from the station",
};
const INVENTORY_RULE =
  "Railway stations in Switzerland, by national number, where a scheduled train of the service day lets passengers off in the baseline. Fixed for both runs.";

const NO_TRIPS: readonly PairedTrip[] = [];
const NO_PLACES: readonly Place[] = [];

/**
 * Regional impact of the scenario that Scenario Lab ran last: what is in reach, who is affected and
 * what the trips emit. Loads nothing before it is opened.
 */
export function useImpact(query: {
  scenarios: ScenariosController;
  playback: Playback;
  atlas: Atlas | null;
  encoding: Encoding;
  /** Whether Scenario Lab is open at all. */
  open: boolean;
  start?: () => ReachService;
}): ImpactController {
  const { scenarios, playback, atlas, encoding, start = startReach } = query;
  const { baseline, result, stale, compareMode, selectOutcome } = scenarios;
  const manifest = useView(playback, (view) => view.manifest);
  const calendar = useView(playback, (view) => view.calendar);
  const railState = useView(playback, (view) => view.modes.rail);
  const rail = railState === "ready" ? playback.timetable("rail") : undefined;

  const [entered, setEntered] = useState(false);
  const active = query.open && entered;
  const [kind, setKind] = useState<"pilot" | "example">("pilot");
  const [view, setViewState] = useState<ImpactView>("reach");
  const [budget, setBudget] = useState<Budget>(30);
  const [filters, setFilters] = useState<Filters>({});
  const [wanted, setSelected] = useState<Selected>(NOTHING);
  const [announced, setAnnounced] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [asked, setAsked] = useState<{ scenario: string; time: string } | null>(null);

  const pilot = kind === "pilot";
  const status: ImpactStatus = !pilot
    ? "ready"
    : !result
      ? "none"
      : stale
        ? "stale"
        : supported(result)
          ? "ready"
          : "unsupported";
  const run = pilot && status === "ready" ? result : null;

  // --- the fictional example ------------------------------------------------------------------

  const [example, setExample] = useState<Answered<ImpactDataset> | null>(null);
  const exampleKey = `example:${attempt}`;
  useEffect(() => {
    if (!active || pilot) return;
    let wanted = true;
    import("../features/impact/data/example.json").then(
      ({ default: document }) => {
        if (wanted) setExample({ key: exampleKey, data: parseImpact(document) });
      },
      (error: unknown) => {
        if (wanted) setExample({ key: exampleKey, message: messageOf(error) });
      },
    );
    return () => {
      wanted = false;
    };
  }, [active, pilot, exampleKey]);
  const invented = pilot ? null : answerFor(example, exampleKey);

  // --- emission factors -----------------------------------------------------------------------

  const [factors, setFactors] = useState<Answered<EmissionRegister> | null>(null);
  const factorsKey = `factors:${attempt}`;
  const hasFactors = factors?.data !== undefined;
  useEffect(() => {
    if (!active || !pilot || hasFactors) return;
    const abort = new AbortController();
    loadEmissionRegister(abort.signal).then(
      (data) => {
        setFactors({ key: factorsKey, data });
      },
      (error: unknown) => {
        if (!abort.signal.aborted) setFactors({ key: factorsKey, message: messageOf(error) });
      },
    );
    return () => {
      abort.abort();
    };
  }, [active, pilot, hasFactors, factorsKey]);

  // --- the question ---------------------------------------------------------------------------

  const edits = useMemo(() => (run ? supplyEdits(run) : null), [run]);
  const pilotOrigins = useMemo(() => {
    const corridor = PILOT_CORRIDORS.find(({ scope }) => scope === baseline?.scope);
    if (!corridor || !atlas) return NO_PLACES;
    return [
      ...corridor.communes.map(({ stopNumber }) => stopNumber),
      ...corridor.interchangeStops,
    ].flatMap((number): Place[] => {
      const station = atlas.get(stationId(number));
      return station ? [{ id: station.id, name: station.name, center: station.center }] : [];
    });
  }, [baseline?.scope, atlas]);
  const candidates = useMemo(
    () =>
      (atlas?.entities ?? [])
        .filter(({ kind: type }) => type === "station")
        .map(({ id }) => numberOf(id))
        .sort((a, b) => a - b),
    [atlas],
  );
  const instant = useMemo(() => {
    if (!run || !baseline || !calendar || !edits) return null;
    const usual = defaultDeparture(baseline, edits);
    const time = asked?.scenario === run.canonicalKey ? asked.time : null;
    return time === null || usual === null
      ? usual
      : departureAt(calendar, run.serviceDate, time, usual);
  }, [run, baseline, calendar, edits, asked]);

  const changes = useMemo(() => {
    if (!run || !baseline) return [];
    const describe = (id: string, what: string) => {
      const train = baseline.index.byInstanceId.get(id);
      if (!train) return `${id}: ${what}`;
      const known = baseline.services.find(({ tripInstanceId }) => tripInstanceId === id);
      const number = train.trainNumber === null ? "" : ` #${train.trainNumber}`;
      const from = known
        ? `${formatHHMM(known.firstBoardMs)} from ${known.firstBoardStopName}`
        : train.calls[0] &&
          `${formatHHMM(train.calls[0].departureMs)} from ${train.calls[0].stopName}`;
      return `${train.route.name}${number}, ${from ?? ""} to ${train.headsign} (${train.agency}): ${what}`;
    };
    return run.scenario.interventions.flatMap((edit): string[] => {
      switch (edit.kind) {
        case "cancel_trip":
          return [describe(edit.tripInstanceId, "canceled")];
        case "delay_trip":
          return [describe(edit.tripInstanceId, `${edit.delaySeconds / 60} minutes late`)];
        case "add_trip":
          return [
            describe(
              edit.templateTripInstanceId,
              `an extra train ${Math.abs(edit.departureShiftSeconds) / 60} minutes ${edit.departureShiftSeconds > 0 ? "after" : "before"} it`,
            ),
          ];
        case "reduce_commute_demand":
          return [`${Math.round(edit.fraction * 100)}% of commuters work from home`];
        case "close_road":
          return [];
      }
    });
  }, [run, baseline]);

  const request = useMemo<ReachRequest | null>(
    () =>
      active && run && edits && instant !== null && pilotOrigins.length > 0
        ? {
            serviceDate: run.serviceDate,
            departure: instant,
            origins: pilotOrigins.map(({ id }) => numberOf(id)),
            candidates,
            edits,
          }
        : null,
    [active, run, edits, instant, pilotOrigins, candidates],
  );
  const reachKey = request ? `${run?.canonicalKey ?? ""}:${request.departure}:${attempt}` : "";

  // --- the worker -----------------------------------------------------------------------------

  const worker = useRef<{ service: ReachService; ready: Promise<void> } | null>(null);
  const [answer, setAnswer] = useState<Answered<ReachAnswer> | null>(null);
  const railPath = manifest?.modes.find(({ mode }) => mode === "rail")?.path;
  useEffect(() => {
    if (!request || !manifest || railPath === undefined) return;
    if (!worker.current) {
      const service = start();
      const ready = service.open({
        path: dataUrl(railPath),
        timezone: manifest.timezone,
        firstDate: manifest.firstDate,
        lastDate: manifest.lastDate,
        feedVersion: manifest.feedVersion,
      });
      worker.current = { service, ready };
    }
    const { service, ready } = worker.current;
    let wanted = true;
    ready
      .then(() => service.reach(request))
      .then(
        (data) => {
          if (wanted && data) setAnswer({ key: reachKey, data });
        },
        (error: unknown) => {
          if (wanted) setAnswer({ key: reachKey, message: messageOf(error) });
        },
      );
    // A late answer must not replace the one to a newer question.
    return () => {
      wanted = false;
    };
  }, [request, reachKey, manifest, railPath, start]);
  useEffect(
    () => () => {
      worker.current?.service.close();
      worker.current = null;
    },
    [],
  );

  const reach = useMemo((): Loaded<ReachData> => {
    if (invented) {
      return invented.state === "ready" ? { state: "ready", data: invented.data.reach } : invented;
    }
    const loaded = answerFor(answer, reachKey);
    if (loaded.state !== "ready" || !atlas) return loaded.state === "failed" ? loaded : LOADING;
    const { destinations, before, after } = loaded.data;
    const data: ReachData = {
      origins: pilotOrigins,
      destinations: destinations.flatMap((number): Place[] => {
        const station = atlas.get(stationId(number));
        return station ? [{ id: station.id, name: station.name, center: station.center }] : [];
      }),
      before,
      after,
    };
    checkReach(data);
    return { state: "ready", data };
  }, [invented, answer, reachKey, atlas, pilotOrigins]);

  // --- trips and their emissions --------------------------------------------------------------

  const trips = useMemo(() => {
    if (invented) return invented.state === "ready" ? invented.data.trips : NO_TRIPS;
    if (!active || !run || !rail || pilotOrigins.length === 0) return NO_TRIPS;
    const made = pilotTrips(run.outcomes, rail);
    checkTrips(made, pilotOrigins);
    return made;
  }, [invented, active, run, rail, pilotOrigins]);
  const register = useMemo((): Loaded<EmissionRegister> => {
    if (invented) {
      return invented.state === "ready"
        ? { state: "ready", data: invented.data.register }
        : invented;
    }
    return factors?.data ? { state: "ready", data: factors.data } : answerFor(factors, factorsKey);
  }, [invented, factors, factorsKey]);
  const ledger = useMemo(
    () =>
      register.state === "ready" && trips.length > 0 ? buildLedger(trips, register.data) : null,
    [register, trips],
  );
  const origins =
    invented?.state === "ready" ? invented.data.reach.origins : pilot ? pilotOrigins : NO_PLACES;

  const shownTrips = useMemo(
    () => (Object.keys(filters).length === 0 ? trips : select(trips, filters)),
    [trips, filters],
  );
  // The corridor or a filter may have changed since. What is not there any more is not selected.
  const selected = useMemo((): Selected => {
    if (!origins.some(({ id }) => id === wanted.originId)) return NOTHING;
    const gone = !shownTrips.some(({ demandId }) => demandId === wanted.demandId);
    return gone ? { ...wanted, demandId: null } : wanted;
  }, [origins, shownTrips, wanted]);

  const experiment = useMemo((): Experiment | null => {
    if (invented) return invented.state === "ready" ? invented.data.experiment : null;
    if (!run || instant === null || !calendar) return null;
    const known = reach.state === "ready" ? reach.data.destinations.map(({ id }) => id) : null;
    const used = register.state === "ready" ? register.data : null;
    const base = {
      schemaVersion: "1.0" as const,
      kind: "pilot" as const,
      scenarioId: run.canonicalKey,
      scenarioTitle: run.scenario.title ?? "Scenario",
      baselineId: run.baselineId,
      region: run.experiment.pilotScope,
      serviceDate: run.serviceDate,
      timeZone: run.experiment.timeZone,
      departure: calendar.format(instant),
      seed: run.experiment.seed,
      plannerVersion: run.experiment.plannerVersion,
      profile: PROFILE,
      ...(known
        ? {
            inventory: {
              id: `stations-${fnv1aHex(known.join())}`,
              label: "Station areas",
              count: known.length,
              rule: INVENTORY_RULE,
            },
          }
        : {}),
      factorIds: used?.factors.map(({ id }) => id) ?? [],
      boundary: used?.boundary.id ?? "",
      sources: [
        { id: "ski.timetable-2027", version: run.experiment.feedVersion },
        { id: "population", version: run.experiment.populationBuildId },
        ...(used?.factors.map(({ datasetId, datasetVersion }) => ({
          id: datasetId,
          version: datasetVersion,
        })) ?? []),
      ],
    };
    const grams = used?.factors.map(({ gramsPerKm }) => gramsPerKm);
    return { ...base, id: `imp-${fnv1aHex(JSON.stringify([base, grams]))}` };
  }, [invented, run, instant, calendar, reach, register]);

  // --- the way to one destination -------------------------------------------------------------

  const [way, setWay] = useState<Answered<PathAnswer> | null>(null);
  const wayFrom = selected.originId ?? "";
  const wayTo = selected.destinationId ?? "";
  const wayKey = request && wayFrom && wayTo ? `${reachKey}:${wayFrom}:${wayTo}` : null;
  useEffect(() => {
    if (wayKey === null || !request || !worker.current) return;
    const { service, ready } = worker.current;
    let wanted = true;
    ready
      .then(() =>
        service.path({
          serviceDate: request.serviceDate,
          departure: request.departure,
          edits: request.edits,
          origin: numberOf(wayFrom),
          destination: numberOf(wayTo),
        }),
      )
      .then(
        (data) => {
          if (wanted) setWay({ key: wayKey, data });
        },
        (error: unknown) => {
          if (wanted) setWay({ key: wayKey, message: messageOf(error) });
        },
      );
    return () => {
      wanted = false;
    };
  }, [wayKey, wayFrom, wayTo, request]);
  const path = wayKey === null ? null : answerFor(way, wayKey);
  const found = path?.state === "ready" ? path.data : null;

  const comparison = useMemo(
    () =>
      active && rail && found
        ? comparisonFeatures(rail, found.before, found.after, compareMode)
        : null,
    [active, rail, found, compareMode],
  );
  const line = (compareMode === "baseline" ? found?.before : (found?.after ?? found?.before))
    ?.legs[0];
  const comparisonColor = line ? encoding.way(line.route, "rail") : null;

  // --- the map --------------------------------------------------------------------------------

  const shownLedger = useMemo((): Ledger | null => {
    if (!ledger || shownTrips === trips) return ledger;
    return { ...ledger, trips: ledger.trips.filter(({ trip }) => inCohort(trip, filters)) };
  }, [ledger, shownTrips, trips, filters]);
  const reachData = reach.state === "ready" ? reach.data : null;
  const points = useMemo(
    () =>
      active && status === "ready"
        ? impactPoints({
            view,
            mode: compareMode,
            origins,
            reach: reachData,
            budget,
            trips: shownTrips,
            ledger: shownLedger,
            originId: selected.originId,
            destinationId: selected.destinationId,
          })
        : null,
    [
      active,
      status,
      view,
      compareMode,
      origins,
      reachData,
      budget,
      shownTrips,
      shownLedger,
      selected,
    ],
  );

  // --- what visitors do -----------------------------------------------------------------------

  const go = useCallback((next: Partial<Selected>, announce = true) => {
    setSelected((now) => ({ ...now, ...next }));
    if (announce) setAnnounced((count) => count + 1);
  }, []);
  const open = useCallback(() => {
    selectOutcome(null);
    setEntered(true);
  }, [selectOutcome]);
  const close = useCallback(() => {
    selectOutcome(null);
    setEntered(false);
  }, [selectOutcome]);
  const showExample = useCallback(
    (on: boolean) => {
      selectOutcome(null);
      setSelected(NOTHING);
      setFilters({});
      setKind(on ? "example" : "pilot");
    },
    [selectOutcome],
  );
  const setView = useCallback(
    (next: ImpactView) => {
      selectOutcome(null);
      setViewState(next);
      // The origin stays. What was open about it belongs to the view that was left.
      setSelected((now) => ({ ...NOTHING, originId: now.originId }));
    },
    [selectOutcome],
  );
  const setDeparture = useCallback(
    (time: string | null) => {
      setAsked(time === null || !run ? null : { scenario: run.canonicalKey, time });
    },
    [run],
  );
  const { originId, evidence, destinationId, demandId } = selected;
  const back = useCallback(() => {
    if (destinationId !== null || demandId !== null) go({ destinationId: null, demandId: null });
    else if (evidence) go({ evidence: false });
    else go({ originId: null }, false);
  }, [destinationId, demandId, evidence, go]);
  const pick = (id: string): boolean => {
    if (!active || status !== "ready") return false;
    if (view === "reach" && originId !== null && id !== originId) {
      if (!reachData?.destinations.some((place) => place.id === id)) return false;
      go({ evidence: true, destinationId: id }, false);
      return true;
    }
    if (!origins.some((place) => place.id === id)) return false;
    selectOutcome(null);
    go({ ...NOTHING, originId: id }, false);
    return true;
  };

  const settled = reach.state !== "loading" && register.state !== "loading";
  const exportCsv = () => {
    if (!experiment || !settled) return null;
    const rows =
      view === "reach"
        ? reachData && reachRows(reachData, budget)
        : view === "travelers"
          ? travelerRows(origins, trips, filters)
          : ledger &&
            register.state === "ready" &&
            footprintRows(origins, ledger, register.data, filters);
    return rows
      ? {
          name: `${experiment.id}-${view}.csv`,
          text: toCsv(experiment, view, rows, budget, filters),
        }
      : null;
  };
  const exportManifest = () => {
    if (!experiment || !settled) return null;
    const parts = {
      experiment,
      origins,
      reach: reachData,
      register: register.state === "ready" ? register.data : null,
    };
    return {
      name: `${experiment.id}-manifest.json`,
      text: toManifest(parts, view, budget, filters, run?.scenario ?? null),
    };
  };

  return {
    active,
    kind,
    status,
    view,
    budget,
    filters,
    experiment,
    settled,
    changesTrains:
      !edits || edits.canceled.length + edits.delays.length + edits.additions.length > 0,
    origins,
    reach,
    trips: shownTrips,
    register,
    ledger: shownLedger,
    edits,
    departure:
      experiment === null
        ? null
        : {
            time: experiment.departure.slice(11, 16),
            chosen: pilot && asked !== null && asked.scenario === run?.canonicalKey,
          },
    changes,
    closesRoad: run?.scenario.interventions.some((edit) => edit.kind === "close_road") ?? false,
    originId,
    evidence,
    destinationId,
    demandId,
    path,
    announced,
    points,
    comparison,
    comparisonColor,
    open,
    close,
    showExample,
    setView,
    setBudget,
    setFilters,
    setDeparture,
    selectOrigin: (id) => {
      selectOutcome(null);
      go({ ...NOTHING, originId: id }, id !== null);
    },
    showEvidence: () => {
      go({ evidence: true });
    },
    selectDestination: (id) => {
      go({ evidence: true, destinationId: id });
    },
    selectTrip: (id) => {
      go({ evidence: true, demandId: id });
    },
    back,
    pick,
    retry: () => {
      // A worker that could not read the timetable has to start over.
      if (reach.state === "failed") {
        worker.current?.service.close();
        worker.current = null;
      }
      setAttempt((count) => count + 1);
    },
    exportCsv,
    exportManifest,
  };
}
