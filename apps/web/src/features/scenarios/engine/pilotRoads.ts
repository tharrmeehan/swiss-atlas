/**
 * Bounded interactive road-closure pilot for the Baden–Mägenwil–Zürich corridor (WP 09).
 *
 * Works completely from static code without requiring gitignored `full/network.bin`, using real
 * corridor waypoints (A1 Bareggtunnel, Mellingen, Wettingen, Killwangen, Dietikon, Schlieren,
 * Zürich) so directed road closures `[start, end)` can be interactively edited, routed with
 * time-dependent Dijkstra and compared on the map in any static deployment.
 */
import type { FeatureCollection } from "geojson";
import {
  buildRoadEdgeDeltas,
  buildRoadGraph,
  routeDirectedRoad,
  routeExposedToClosures,
  type DirectedRoadEdge,
  type RoadEdgeDelta,
  type RoadRoute,
  type TimedClosure,
} from "./roads";
import type { CompareMode } from "../rendering/comparison";

export type PilotRoadDemand = {
  readonly demandId: string;
  readonly person: number;
  readonly originNode: string;
  readonly originName: string;
  readonly destinationNode: string;
  readonly destinationName: string;
  readonly departureSeconds: number;
  readonly latestArrivalSeconds: number | null;
};

export type PilotRoadOutcome = {
  readonly demand: PilotRoadDemand;
  readonly directlyExposed: boolean;
  readonly changed: boolean;
  readonly baseline: RoadRoute | null;
  readonly scenario: RoadRoute | null;
  readonly arrivalDeltaSeconds: number | null;
  readonly distanceDeltaMetres: number | null;
  readonly explanation: string;
};

export type PilotRoadScenarioResult = {
  readonly closure: TimedClosure;
  readonly closedEdge: DirectedRoadEdge;
  readonly outcomes: readonly PilotRoadOutcome[];
  readonly affectedOutcomes: readonly PilotRoadOutcome[];
  readonly edgeDeltas: readonly RoadEdgeDelta[];
  readonly exposedCount: number;
  readonly detouredCount: number;
  readonly strandedCount: number;
  readonly meanDeltaSeconds: number | null;
  readonly totalCarMinutesDelta: number;
  readonly totalCarKmDelta: number;
  readonly computeMs: number;
};

/** Real-geography corridor edges (WGS84 lon/lat) around Baden, Mägenwil, Wettingen & Dietikon. */
const CORRIDOR_EDGES: readonly DirectedRoadEdge[] = [
  // Main A1 motorway corridor eastbound & westbound
  {
    edgeKey: "pilot:a1-baregg:eb",
    fromNode: "birrfeld",
    toNode: "neuenhof",
    travelSeconds: 420, // 7 min
    distanceMetres: 8_400,
    name: "A1 Bareggtunnel",
    directionLabel: "eastbound (Mägenwil → Neuenhof)",
    reverseEdgeKey: "pilot:a1-baregg:wb",
    geometry: [
      [8.229, 47.434],
      [8.258, 47.441],
      [8.287, 47.454],
      [8.316, 47.455],
    ],
  },
  {
    edgeKey: "pilot:a1-baregg:wb",
    fromNode: "neuenhof",
    toNode: "birrfeld",
    travelSeconds: 420,
    distanceMetres: 8_400,
    name: "A1 Bareggtunnel",
    directionLabel: "westbound (Neuenhof → Mägenwil)",
    reverseEdgeKey: "pilot:a1-baregg:eb",
    geometry: [
      [8.316, 47.455],
      [8.287, 47.454],
      [8.258, 47.441],
      [8.229, 47.434],
    ],
  },
  {
    edgeKey: "pilot:a1-limmattal:eb",
    fromNode: "neuenhof",
    toNode: "dietikon",
    travelSeconds: 300, // 5 min
    distanceMetres: 6_600,
    name: "A1 Limmattal",
    directionLabel: "eastbound (Neuenhof → Dietikon)",
    reverseEdgeKey: "pilot:a1-limmattal:wb",
    geometry: [
      [8.316, 47.455],
      [8.352, 47.438],
      [8.401, 47.405],
    ],
  },
  {
    edgeKey: "pilot:a1-limmattal:wb",
    fromNode: "dietikon",
    toNode: "neuenhof",
    travelSeconds: 300,
    distanceMetres: 6_600,
    name: "A1 Limmattal",
    directionLabel: "westbound (Dietikon → Neuenhof)",
    reverseEdgeKey: "pilot:a1-limmattal:eb",
    geometry: [
      [8.401, 47.405],
      [8.352, 47.438],
      [8.316, 47.455],
    ],
  },
  {
    edgeKey: "pilot:a1-zurich:eb",
    fromNode: "dietikon",
    toNode: "zurich",
    travelSeconds: 480, // 8 min
    distanceMetres: 9_800,
    name: "A1H Limmattal–Zürich",
    directionLabel: "eastbound (Dietikon → Zürich)",
    reverseEdgeKey: "pilot:a1-zurich:wb",
    geometry: [
      [8.401, 47.405],
      [8.449, 47.397],
      [8.515, 47.391],
    ],
  },
  {
    edgeKey: "pilot:a1-zurich:wb",
    fromNode: "zurich",
    toNode: "dietikon",
    travelSeconds: 480,
    distanceMetres: 9_800,
    name: "A1H Limmattal–Zürich",
    directionLabel: "westbound (Zürich → Dietikon)",
    reverseEdgeKey: "pilot:a1-zurich:eb",
    geometry: [
      [8.515, 47.391],
      [8.449, 47.397],
      [8.401, 47.405],
    ],
  },
  // Northern Baden–Wettingen bypass (longer alternative when A1 Bareggtunnel is closed)
  {
    edgeKey: "pilot:k279-baden:eb",
    fromNode: "birrfeld",
    toNode: "baden",
    travelSeconds: 540, // 9 min
    distanceMetres: 7_900,
    name: "Mellingerstrasse → Baden",
    directionLabel: "northbound (Mägenwil → Baden)",
    reverseEdgeKey: "pilot:k279-baden:wb",
    geometry: [
      [8.229, 47.434],
      [8.273, 47.456],
      [8.308, 47.473],
    ],
  },
  {
    edgeKey: "pilot:k279-baden:wb",
    fromNode: "baden",
    toNode: "birrfeld",
    travelSeconds: 540,
    distanceMetres: 7_900,
    name: "Mellingerstrasse → Mägenwil",
    directionLabel: "southbound (Baden → Mägenwil)",
    reverseEdgeKey: "pilot:k279-baden:eb",
    geometry: [
      [8.308, 47.473],
      [8.273, 47.456],
      [8.229, 47.434],
    ],
  },
  {
    edgeKey: "pilot:h3-wettingen:eb",
    fromNode: "baden",
    toNode: "neuenhof",
    travelSeconds: 300, // 5 min (total bypass 14 min vs 7 min tunnel -> +7 min detour)
    distanceMetres: 3_600,
    name: "Landstrasse Baden–Neuenhof",
    directionLabel: "southbound (Baden → Neuenhof)",
    reverseEdgeKey: "pilot:h3-wettingen:wb",
    geometry: [
      [8.308, 47.473],
      [8.317, 47.466],
      [8.316, 47.455],
    ],
  },
  {
    edgeKey: "pilot:h3-wettingen:wb",
    fromNode: "neuenhof",
    toNode: "baden",
    travelSeconds: 300,
    distanceMetres: 3_600,
    name: "Landstrasse Neuenhof–Baden",
    directionLabel: "northbound (Neuenhof → Baden)",
    reverseEdgeKey: "pilot:h3-wettingen:eb",
    geometry: [
      [8.316, 47.455],
      [8.317, 47.466],
      [8.308, 47.473],
    ],
  },
  // Southern Rohrdorferberg–Mutschellen bypass (detour when A1 Limmattal is closed)
  {
    edgeKey: "pilot:rohrdorf:eb",
    fromNode: "birrfeld",
    toNode: "mutschellen",
    travelSeconds: 660, // 11 min
    distanceMetres: 10_200,
    name: "K276 Mellingen–Rohrdorferberg",
    directionLabel: "southeastbound (Mägenwil → Mutschellen)",
    reverseEdgeKey: "pilot:rohrdorf:wb",
    geometry: [
      [8.229, 47.434],
      [8.274, 47.419],
      [8.332, 47.392],
    ],
  },
  {
    edgeKey: "pilot:rohrdorf:wb",
    fromNode: "mutschellen",
    toNode: "birrfeld",
    travelSeconds: 660,
    distanceMetres: 10_200,
    name: "K276 Rohrdorferberg–Mellingen",
    directionLabel: "northwestbound (Mutschellen → Mägenwil)",
    reverseEdgeKey: "pilot:rohrdorf:eb",
    geometry: [
      [8.332, 47.392],
      [8.274, 47.419],
      [8.229, 47.434],
    ],
  },
  {
    edgeKey: "pilot:mutschellen-dietikon:eb",
    fromNode: "mutschellen",
    toNode: "dietikon",
    travelSeconds: 480, // 8 min (19 min vs 12 min A1 -> +7 min detour)
    distanceMetres: 7_200,
    name: "Mutschellen–Dietikon",
    directionLabel: "eastbound (Mutschellen → Dietikon)",
    reverseEdgeKey: "pilot:mutschellen-dietikon:wb",
    geometry: [
      [8.332, 47.392],
      [8.374, 47.396],
      [8.401, 47.405],
    ],
  },
  {
    edgeKey: "pilot:mutschellen-dietikon:wb",
    fromNode: "dietikon",
    toNode: "mutschellen",
    travelSeconds: 480,
    distanceMetres: 7_200,
    name: "Dietikon–Mutschellen",
    directionLabel: "westbound (Dietikon → Mutschellen)",
    reverseEdgeKey: "pilot:mutschellen-dietikon:eb",
    geometry: [
      [8.401, 47.405],
      [8.374, 47.396],
      [8.332, 47.392],
    ],
  },
  // Local Furttal link Neuenhof -> Baden -> Dietikon (for Neuenhof-originating trips when Limmattal closes)
  {
    edgeKey: "pilot:furttal:eb",
    fromNode: "baden",
    toNode: "dietikon",
    travelSeconds: 660, // 11 min
    distanceMetres: 10_400,
    name: "Furttalstrasse Wettingen–Dietikon",
    directionLabel: "eastbound (Baden → Dietikon)",
    reverseEdgeKey: "pilot:furttal:wb",
    geometry: [
      [8.308, 47.473],
      [8.368, 47.454],
      [8.401, 47.405],
    ],
  },
  {
    edgeKey: "pilot:furttal:wb",
    fromNode: "dietikon",
    toNode: "baden",
    travelSeconds: 660,
    distanceMetres: 10_400,
    name: "Furttalstrasse Dietikon–Wettingen",
    directionLabel: "westbound (Dietikon → Baden)",
    reverseEdgeKey: "pilot:furttal:eb",
    geometry: [
      [8.401, 47.405],
      [8.368, 47.454],
      [8.308, 47.473],
    ],
  },
];

export const PILOT_ROAD_GRAPH = buildRoadGraph("pilot-baden-zurich-roads-v1", CORRIDOR_EDGES);

/** Primary directed corridor edges exposed in the interactive Scenario Lab road closure editor. */
export const PILOT_CLOSABLE_EDGES: readonly DirectedRoadEdge[] = [
  PILOT_ROAD_GRAPH.edges.get("pilot:a1-baregg:eb")!,
  PILOT_ROAD_GRAPH.edges.get("pilot:a1-baregg:wb")!,
  PILOT_ROAD_GRAPH.edges.get("pilot:a1-limmattal:eb")!,
  PILOT_ROAD_GRAPH.edges.get("pilot:a1-limmattal:wb")!,
];

export const PILOT_VALID_EDGE_KEYS: ReadonlySet<string> = new Set(PILOT_ROAD_GRAPH.edges.keys());

/**
 * Deterministic private-car sample cohort across the morning peak (07:45–08:45) covering before,
 * during and after a `[08:00, 08:30)` closure in both directions so half-open boundaries and
 * reverse-edge preservation are immediately visible.
 */
export const PILOT_ROAD_DEMANDS: readonly PilotRoadDemand[] = [
  {
    demandId: "road-pilot:101:0",
    person: 5730101,
    originNode: "birrfeld",
    originName: "Mägenwil (A1)",
    destinationNode: "zurich",
    destinationName: "Zürich",
    departureSeconds: 7 * 3600 + 59 * 60 + 59, // 07:59:59 — just before 08:00!
    latestArrivalSeconds: null,
  },
  {
    demandId: "road-pilot:102:0",
    person: 5730102,
    originNode: "birrfeld",
    originName: "Mägenwil (A1)",
    destinationNode: "zurich",
    destinationName: "Zürich",
    departureSeconds: 8 * 3600, // 08:00:00 — blocked by [08:00, 08:30)
    latestArrivalSeconds: null,
  },
  {
    demandId: "road-pilot:103:0",
    person: 5730103,
    originNode: "birrfeld",
    originName: "Mägenwil (A1)",
    destinationNode: "dietikon",
    destinationName: "Dietikon",
    departureSeconds: 8 * 3600 + 10 * 60, // 08:10:00 — blocked
    latestArrivalSeconds: null,
  },
  {
    demandId: "road-pilot:104:0",
    person: 5730104,
    originNode: "birrfeld",
    originName: "Mägenwil (A1)",
    destinationNode: "neuenhof",
    destinationName: "Neuenhof",
    departureSeconds: 8 * 3600 + 18 * 60, // 08:18:00 — blocked
    latestArrivalSeconds: null,
  },
  {
    demandId: "road-pilot:105:0",
    person: 5730105,
    originNode: "birrfeld",
    originName: "Mägenwil (A1)",
    destinationNode: "zurich",
    destinationName: "Zürich",
    departureSeconds: 8 * 3600 + 30 * 60, // 08:30:00 — reopened (exclusive end)
    latestArrivalSeconds: null,
  },
  {
    demandId: "road-pilot:106:0",
    person: 5730106,
    originNode: "zurich",
    originName: "Zürich",
    destinationNode: "birrfeld",
    destinationName: "Mägenwil (A1)",
    departureSeconds: 8 * 3600 + 5 * 60, // 08:05:00 — westbound (reverse stays open for EB closure)
    latestArrivalSeconds: null,
  },
  {
    demandId: "road-pilot:107:0",
    person: 5730107,
    originNode: "dietikon",
    originName: "Dietikon",
    destinationNode: "birrfeld",
    destinationName: "Mägenwil (A1)",
    departureSeconds: 8 * 3600 + 12 * 60, // 08:12:00 — westbound
    latestArrivalSeconds: null,
  },
  {
    demandId: "road-pilot:108:0",
    person: 5730108,
    originNode: "neuenhof",
    originName: "Neuenhof",
    destinationNode: "zurich",
    destinationName: "Zürich",
    departureSeconds: 8 * 3600 + 15 * 60, // 08:15:00 — hits A1 Limmattal EB
    latestArrivalSeconds: null,
  },
];

export function formatClockSeconds(totalSeconds: number): string {
  const s = ((Math.round(totalSeconds) % 86400) + 86400) % 86400;
  const hh = String(Math.floor(s / 3600)).padStart(2, "0");
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = s % 60;
  return ss === 0 ? `${hh}:${mm}` : `${hh}:${mm}:${String(ss).padStart(2, "0")}`;
}

/** Runs one timed directed road closure across the pilot private-car cohort without mutating baselines. */
export function runPilotRoadClosure(closure: TimedClosure): PilotRoadScenarioResult {
  const started = performance.now();
  const closedEdge = PILOT_ROAD_GRAPH.edges.get(closure.edgeKey);
  if (!closedEdge) {
    throw new Error(`Unknown pilot road edge "${closure.edgeKey}"`);
  }

  const outcomes: PilotRoadOutcome[] = [];
  const baselineRoutes: (RoadRoute | null)[] = [];
  const scenarioRoutes: (RoadRoute | null)[] = [];

  let exposedCount = 0;
  let detouredCount = 0;
  let strandedCount = 0;
  let deltaSumS = 0;
  let deltaPairs = 0;
  let totalDistDeltaM = 0;

  for (const demand of PILOT_ROAD_DEMANDS) {
    const base = routeDirectedRoad(
      PILOT_ROAD_GRAPH,
      demand.originNode,
      demand.destinationNode,
      demand.departureSeconds,
      [],
      { latestArrivalSeconds: demand.latestArrivalSeconds },
    ).route;
    const exposed = base !== null && routeExposedToClosures(base, [closure]) !== null;
    if (exposed) exposedCount += 1;

    const scen = routeDirectedRoad(
      PILOT_ROAD_GRAPH,
      demand.originNode,
      demand.destinationNode,
      demand.departureSeconds,
      [closure],
      { latestArrivalSeconds: demand.latestArrivalSeconds },
    );

    baselineRoutes.push(base);
    scenarioRoutes.push(scen.route);

    const changed =
      base?.key !== scen.route?.key || base?.arrivalSeconds !== scen.route?.arrivalSeconds;
    const arrivalDeltaSeconds =
      base && scen.route ? scen.route.arrivalSeconds - base.arrivalSeconds : null;
    const distanceDeltaMetres =
      base && scen.route ? scen.route.distanceMetres - base.distanceMetres : null;

    if (base && scen.route) {
      deltaSumS += arrivalDeltaSeconds!;
      deltaPairs += 1;
      totalDistDeltaM += distanceDeltaMetres!;
      if (changed) detouredCount += 1;
    } else if (base && !scen.route) {
      strandedCount += 1;
    }

    let explanation: string;
    if (!exposed) {
      const reverseKey = closedEdge.reverseEdgeKey;
      const usedReverse = reverseKey ? base?.edgeKeys.includes(reverseKey) : false;
      explanation =
        usedReverse && reverseKey
          ? `Unaffected: travels reverse direction (${PILOT_ROAD_GRAPH.edges.get(reverseKey)?.directionLabel ?? "opposite"}), which remains open.`
          : `Unaffected: enters corridor outside [${formatClockSeconds(closure.startSeconds)}, ${formatClockSeconds(closure.endSeconds)}).`;
    } else if (!scen.route) {
      explanation = `Blocked on ${closedEdge.name} (${closedEdge.directionLabel}) at ${formatClockSeconds(demand.departureSeconds)}; no eligible detour found.`;
    } else {
      const diffMin = Math.round((arrivalDeltaSeconds ?? 0) / 60);
      const via = scen.route.edgeKeys
        .map((k) => PILOT_ROAD_GRAPH.edges.get(k)?.name ?? k)
        .join(" → ");
      explanation = `Blocked on ${closedEdge.name} (${closedEdge.directionLabel}) during [${formatClockSeconds(closure.startSeconds)}, ${formatClockSeconds(closure.endSeconds)}). Detoured via ${via} (+${diffMin} min, +${((distanceDeltaMetres ?? 0) / 1000).toFixed(1)} km).`;
    }

    outcomes.push({
      demand,
      directlyExposed: exposed,
      changed,
      baseline: base,
      scenario: scen.route,
      arrivalDeltaSeconds,
      distanceDeltaMetres,
      explanation,
    });
  }

  const affectedOutcomes = outcomes
    .filter((o) => o.directlyExposed || o.changed)
    .sort((a, b) => Math.abs(b.arrivalDeltaSeconds ?? 0) - Math.abs(a.arrivalDeltaSeconds ?? 0));

  const edgeDeltas = buildRoadEdgeDeltas(PILOT_ROAD_GRAPH, baselineRoutes, scenarioRoutes, [
    closure,
  ]);

  return {
    closure,
    closedEdge,
    outcomes,
    affectedOutcomes,
    edgeDeltas,
    exposedCount,
    detouredCount,
    strandedCount,
    meanDeltaSeconds: deltaPairs > 0 ? Math.round(deltaSumS / deltaPairs) : null,
    totalCarMinutesDelta: Math.round(deltaSumS / 60),
    totalCarKmDelta: Math.round((totalDistDeltaM / 1000) * 10) / 10,
    computeMs: Math.round(performance.now() - started),
  };
}

/** Builds map GeoJSON for comparing baseline vs detoured private-car routes under a timed closure. */
export function roadComparisonFeatures(
  outcome: PilotRoadOutcome | null,
  closedEdge: DirectedRoadEdge,
  mode: CompareMode,
): FeatureCollection | null {
  const features: FeatureCollection["features"] = [];

  const pushRoute = (route: RoadRoute, part: "active" | "ghost") => {
    const coords: [number, number][][] = [];
    for (const key of route.edgeKeys) {
      const edge = PILOT_ROAD_GRAPH.edges.get(key);
      if (edge?.geometry && edge.geometry.length >= 2) {
        coords.push(edge.geometry.map(([lon, lat]) => [lon, lat]));
      }
    }
    if (coords.length > 0) {
      features.push({
        type: "Feature",
        properties: { part },
        geometry: { type: "MultiLineString", coordinates: coords },
      });
    }
  };

  if (outcome) {
    if (mode === "baseline" && outcome.baseline) {
      pushRoute(outcome.baseline, "active");
    } else if (mode === "scenario" && outcome.scenario) {
      pushRoute(outcome.scenario, "active");
    } else {
      if (outcome.baseline) pushRoute(outcome.baseline, "ghost");
      if (outcome.scenario) pushRoute(outcome.scenario, "active");
    }
  } else if (closedEdge.geometry && closedEdge.geometry.length >= 2) {
    // Preview the closed directed edge before running.
    features.push({
      type: "Feature",
      properties: { part: "ghost" },
      geometry: {
        type: "LineString",
        coordinates: closedEdge.geometry.map(([lon, lat]) => [lon, lat]),
      },
    });
  }

  // Always show a non-color point marker on the closed directed edge in Scenario/Difference views.
  if (mode !== "baseline" && closedEdge.geometry && closedEdge.geometry.length >= 2) {
    const mid = closedEdge.geometry[Math.floor(closedEdge.geometry.length / 2)]!;
    features.push({
      type: "Feature",
      properties: {
        name: `Closed (cars): ${closedEdge.name}`,
        end: "origin",
        part: "active",
      },
      geometry: { type: "Point", coordinates: [mid[0], mid[1]] },
    });
  }

  return features.length > 0 ? { type: "FeatureCollection", features } : null;
}
