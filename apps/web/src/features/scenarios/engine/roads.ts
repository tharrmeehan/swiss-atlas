/**
 * Timed directed road closure router for Scenario Lab (WP 06).
 *
 * Pure engine module: no React, no MapLibre, no mutation of baseline graphs or paths.
 *
 * Semantics (Section 6C):
 * - Private-car intervention only; scheduled buses and footpaths are untouched.
 * - A closure blocks car entry onto a single directed edge during the half-open interval
 *   `[startSeconds, endSeconds)`. A car entering before `startSeconds` finishes traversing it;
 *   a car entering at or after `endSeconds` is eligible.
 * - Reverse edges stay open unless separately closed.
 * - Turn restrictions and turn penalties are preserved.
 * - Waiting until reopening is disabled by default (`allowWaitForReopen = false`) and only
 *   considered when explicitly enabled by policy.
 */
import { waitAt, type Delays, type Network } from "../../roads/data/network";

export type DirectedRoadEdge = {
  readonly edgeKey: string;
  readonly fromNode: string;
  readonly toNode: string;
  readonly travelSeconds: number;
  readonly distanceMetres: number;
  readonly name: string;
  readonly directionLabel: string;
  readonly reverseEdgeKey?: string;
  /** Optional turn restrictions: when present, only transitions to these edgeKeys are allowed. */
  readonly allowedNext?: readonly {
    readonly edgeKey: string;
    readonly turnPenaltySeconds?: number;
  }[];
  /** Optional time-of-day exit wait (e.g. from `delays.bin` via `waitAt`). */
  readonly exitWaitSeconds?: (arrivalSeconds: number) => number;
  /** Optional immutable polyline coordinates for map rendering. */
  readonly geometry?: readonly (readonly [number, number])[];
};

export type RoadGraph = {
  readonly graphId: string;
  readonly edges: ReadonlyMap<string, DirectedRoadEdge>;
  readonly outgoing: ReadonlyMap<string, readonly DirectedRoadEdge[]>;
};

export type TimedClosure = {
  readonly id: string;
  readonly edgeKey: string;
  /** Inclusive closure start, seconds since service-day midnight. */
  readonly startSeconds: number;
  /** Exclusive closure end, seconds since service-day midnight. */
  readonly endSeconds: number;
};

export type BlockedRoadTraversal = {
  readonly edgeKey: string;
  readonly edgeName: string;
  readonly entrySeconds: number;
  readonly closureId: string;
  readonly closureStartSeconds: number;
  readonly closureEndSeconds: number;
  readonly reason: "directed_closure_active";
};

export type RoadTraversal = {
  readonly edgeKey: string;
  readonly entrySeconds: number;
  readonly exitSeconds: number;
  readonly distanceMetres: number;
  readonly waitedForReopenSeconds: number;
};

export type RoadRoute = {
  readonly key: string;
  readonly originNode: string;
  readonly destinationNode: string;
  readonly departureSeconds: number;
  readonly arrivalSeconds: number;
  readonly elapsedSeconds: number;
  readonly distanceMetres: number;
  readonly waitedForReopenSeconds: number;
  readonly traversals: readonly RoadTraversal[];
  readonly edgeKeys: readonly string[];
  readonly mode: "car";
};

export type RoadRouteOptions = {
  /** Whether a car may wait at the edge entrance until `closure.endSeconds`. Default `false`. */
  readonly allowWaitForReopen?: boolean;
  /** Optional hard arrival cutoff in seconds since service-day midnight. */
  readonly latestArrivalSeconds?: number | null;
  /** Optional search cap on settled states to distinguish bounded vs exhaustive search. */
  readonly maxSettledStates?: number | null;
};

export type RoadRouteResult = {
  readonly route: RoadRoute | null;
  readonly blockedAttempts: readonly BlockedRoadTraversal[];
  readonly coverage: "exhaustive_within_horizon" | "bounded_alternatives";
  readonly settledStates: number;
};

export type RoadEdgeDelta = {
  readonly edgeKey: string;
  readonly edgeName: string;
  readonly directionLabel: string;
  readonly closed: boolean;
  readonly baselineEntries: number;
  readonly scenarioEntries: number;
  readonly deltaEntries: number;
};

/** Builds an immutable `RoadGraph` from a list of directed edges. */
export function buildRoadGraph(graphId: string, edgeList: readonly DirectedRoadEdge[]): RoadGraph {
  const edges = new Map<string, DirectedRoadEdge>();
  const outgoing = new Map<string, DirectedRoadEdge[]>();

  for (const edge of edgeList) {
    if (edges.has(edge.edgeKey)) {
      throw new Error(`Duplicate directed edgeKey "${edge.edgeKey}" in road graph "${graphId}"`);
    }
    edges.set(edge.edgeKey, edge);
    let list = outgoing.get(edge.fromNode);
    if (!list) {
      list = [];
      outgoing.set(edge.fromNode, list);
    }
    list.push(edge);
  }

  for (const list of outgoing.values()) {
    list.sort((a, b) => a.edgeKey.localeCompare(b.edgeKey));
  }

  return { graphId, edges, outgoing };
}

/**
 * Extracts a bounded regional `RoadGraph` slice from Swiss Atlas's `Network` (`network.bin`) and
 * optional `Delays` (`delays.bin`) without mutating either.
 */
export function buildRoadGraphFromNetwork(
  network: Network,
  includedDirectedEdges: ReadonlySet<number>,
  delays?: Delays | null,
): RoadGraph {
  const edgeList: DirectedRoadEdge[] = [];
  const keyOf = (edgeId: number) => `net:${network.buildId}:${edgeId}`;

  for (const edgeId of includedDirectedEdges) {
    if (edgeId < 0 || edgeId >= network.used * 2) continue;
    const travelMs = network.time[edgeId]!;
    if (travelMs === 0) continue;

    const segment = edgeId >> 1;
    const reverse = (edgeId & 1) === 1;
    const fromNode = String(reverse ? network.lastNode[segment]! : network.firstNode[segment]!);
    const toNode = String(reverse ? network.firstNode[segment]! : network.lastNode[segment]!);
    const nameIdx = network.name[segment]!;
    const refIdx = network.ref[segment]!;
    const name =
      (nameIdx > 0 ? network.texts[nameIdx - 1] : undefined) ||
      (refIdx > 0 ? network.texts[refIdx - 1] : undefined) ||
      `Segment ${segment}`;

    const allowedNext: { edgeKey: string; turnPenaltySeconds: number }[] = [];
    for (let row = network.turnFirst[edgeId]!; row < network.turnFirst[edgeId + 1]!; row++) {
      const nextEdge = network.turnEdge[row]!;
      if (!includedDirectedEdges.has(nextEdge)) continue;
      if (network.time[nextEdge]! === 0) continue;
      allowedNext.push({
        edgeKey: keyOf(nextEdge),
        turnPenaltySeconds: Math.round(network.turnLost[row]! / 1000),
      });
    }

    const reverseId = edgeId ^ 1;
    edgeList.push({
      edgeKey: keyOf(edgeId),
      fromNode,
      toNode,
      travelSeconds: travelMs / 1000,
      distanceMetres: network.decimetres[segment]! / 10,
      name,
      directionLabel: reverse ? "reverse" : "forward",
      ...(includedDirectedEdges.has(reverseId) && network.time[reverseId]! > 0
        ? { reverseEdgeKey: keyOf(reverseId) }
        : {}),
      allowedNext,
      ...(delays
        ? {
            exitWaitSeconds: (arrivalSeconds: number) =>
              waitAt(delays, edgeId, Math.round(arrivalSeconds * 1000)) / 1000,
          }
        : {}),
    });
  }

  return buildRoadGraph(`network:${network.buildId}`, edgeList);
}

/**
 * Half-open interval test `[startSeconds, endSeconds)` for car entry onto a directed edge.
 * Returns the active blocking closure, or `null` when entry is permitted.
 */
export function blockingClosureAt(
  edgeKey: string,
  entrySeconds: number,
  closures: readonly TimedClosure[],
): TimedClosure | null {
  for (const closure of closures) {
    if (
      closure.edgeKey === edgeKey &&
      entrySeconds >= closure.startSeconds &&
      entrySeconds < closure.endSeconds
    ) {
      return closure;
    }
  }
  return null;
}

/**
 * Checks whether an existing baseline road route would enter any closed directed edge during its
 * closure window, re-evaluating every edge at its actual entry time.
 */
export function routeExposedToClosures(
  route: RoadRoute,
  closures: readonly TimedClosure[],
): BlockedRoadTraversal | null {
  if (closures.length === 0) return null;
  for (const step of route.traversals) {
    const hit = blockingClosureAt(step.edgeKey, step.entrySeconds, closures);
    if (hit) {
      return {
        edgeKey: step.edgeKey,
        edgeName: step.edgeKey,
        entrySeconds: step.entrySeconds,
        closureId: hit.id,
        closureStartSeconds: hit.startSeconds,
        closureEndSeconds: hit.endSeconds,
        reason: "directed_closure_active",
      };
    }
  }
  return null;
}

type SearchState = {
  readonly stateKey: string;
  readonly node: string;
  readonly prevEdgeKey: string | null;
  readonly timeSeconds: number;
  readonly distanceMetres: number;
  readonly waitedForReopenSeconds: number;
  readonly pathKey: string;
  readonly traversals: readonly RoadTraversal[];
};

/**
 * Deterministic time-dependent Dijkstra for a private car trip under timed directed closures.
 *
 * State includes `(node, prevEdgeKey)` so turn restrictions and turn penalties are respected.
 * Never mutates the input graph or any previous route.
 */
export function routeDirectedRoad(
  graph: RoadGraph,
  originNode: string,
  destinationNode: string,
  departureSeconds: number,
  closures: readonly TimedClosure[] = [],
  options: RoadRouteOptions = {},
): RoadRouteResult {
  const allowWaitForReopen = options.allowWaitForReopen ?? false;
  const latestArrival = options.latestArrivalSeconds ?? null;
  const maxSettled = options.maxSettledStates ?? null;

  if (originNode === destinationNode) {
    return {
      route: {
        key: "",
        originNode,
        destinationNode,
        departureSeconds,
        arrivalSeconds: departureSeconds,
        elapsedSeconds: 0,
        distanceMetres: 0,
        waitedForReopenSeconds: 0,
        traversals: [],
        edgeKeys: [],
        mode: "car",
      },
      blockedAttempts: [],
      coverage: "exhaustive_within_horizon",
      settledStates: 0,
    };
  }

  const bestTime = new Map<string, number>();
  const heap: SearchState[] = [];
  const blockedMap = new Map<string, BlockedRoadTraversal>();
  let settledStates = 0;
  let truncated = false;

  const startState: SearchState = {
    stateKey: `${originNode}|`,
    node: originNode,
    prevEdgeKey: null,
    timeSeconds: departureSeconds,
    distanceMetres: 0,
    waitedForReopenSeconds: 0,
    pathKey: "",
    traversals: [],
  };
  bestTime.set(startState.stateKey, departureSeconds);
  heapPush(heap, startState);

  while (heap.length > 0) {
    const current = heapPop(heap)!;
    const known = bestTime.get(current.stateKey);
    if (known !== undefined && current.timeSeconds > known) continue;

    if (latestArrival !== null && current.timeSeconds > latestArrival) continue;

    if (current.node === destinationNode) {
      const edgeKeys = current.traversals.map((t) => t.edgeKey);
      return {
        route: {
          key: edgeKeys.join(">"),
          originNode,
          destinationNode,
          departureSeconds,
          arrivalSeconds: current.timeSeconds,
          elapsedSeconds: current.timeSeconds - departureSeconds,
          distanceMetres: current.distanceMetres,
          waitedForReopenSeconds: current.waitedForReopenSeconds,
          traversals: current.traversals,
          edgeKeys,
          mode: "car",
        },
        blockedAttempts: [...blockedMap.values()].sort(
          (a, b) => a.entrySeconds - b.entrySeconds || a.edgeKey.localeCompare(b.edgeKey),
        ),
        coverage: "exhaustive_within_horizon",
        settledStates,
      };
    }

    if (maxSettled !== null && settledStates >= maxSettled) {
      truncated = true;
      break;
    }
    settledStates += 1;

    const outgoing = candidateNextEdges(graph, current.node, current.prevEdgeKey);
    for (const { edge, turnPenaltySeconds } of outgoing) {
      let entrySeconds = current.timeSeconds + turnPenaltySeconds;
      let waitedForReopen = 0;

      const blocker = blockingClosureAt(edge.edgeKey, entrySeconds, closures);
      if (blocker) {
        const blockKey = `${edge.edgeKey}@${entrySeconds}`;
        if (!blockedMap.has(blockKey)) {
          blockedMap.set(blockKey, {
            edgeKey: edge.edgeKey,
            edgeName: edge.name,
            entrySeconds,
            closureId: blocker.id,
            closureStartSeconds: blocker.startSeconds,
            closureEndSeconds: blocker.endSeconds,
            reason: "directed_closure_active",
          });
        }
        if (!allowWaitForReopen) continue;
        // Wait at entrance until reopening; re-check in case chained closures exist.
        let cursor = blocker.endSeconds;
        let nextBlocker = blockingClosureAt(edge.edgeKey, cursor, closures);
        while (nextBlocker) {
          cursor = nextBlocker.endSeconds;
          nextBlocker = blockingClosureAt(edge.edgeKey, cursor, closures);
        }
        waitedForReopen = cursor - entrySeconds;
        entrySeconds = cursor;
      }

      const rawExit = entrySeconds + edge.travelSeconds;
      const exitWait = edge.exitWaitSeconds ? edge.exitWaitSeconds(rawExit) : 0;
      const exitSeconds = rawExit + exitWait;
      if (latestArrival !== null && exitSeconds > latestArrival) continue;

      const nextStateKey = `${edge.toNode}|${edge.edgeKey}`;
      const prevBest = bestTime.get(nextStateKey);
      if (prevBest !== undefined && exitSeconds >= prevBest) continue;

      bestTime.set(nextStateKey, exitSeconds);
      const traversal: RoadTraversal = {
        edgeKey: edge.edgeKey,
        entrySeconds,
        exitSeconds,
        distanceMetres: edge.distanceMetres,
        waitedForReopenSeconds: waitedForReopen,
      };
      heapPush(heap, {
        stateKey: nextStateKey,
        node: edge.toNode,
        prevEdgeKey: edge.edgeKey,
        timeSeconds: exitSeconds,
        distanceMetres: current.distanceMetres + edge.distanceMetres,
        waitedForReopenSeconds: current.waitedForReopenSeconds + waitedForReopen,
        pathKey: current.pathKey ? `${current.pathKey}>${edge.edgeKey}` : edge.edgeKey,
        traversals: [...current.traversals, traversal],
      });
    }
  }

  return {
    route: null,
    blockedAttempts: [...blockedMap.values()].sort(
      (a, b) => a.entrySeconds - b.entrySeconds || a.edgeKey.localeCompare(b.edgeKey),
    ),
    coverage: truncated ? "bounded_alternatives" : "exhaustive_within_horizon",
    settledStates,
  };
}

export type CarTourLegRequest = {
  readonly legId: string;
  readonly originNode: string;
  readonly destinationNode: string;
  readonly plannedDepartureSeconds: number;
  readonly minActivitySecondsBeforeNext?: number;
  readonly latestArrivalSeconds?: number | null;
};

export type CarTourResult = {
  readonly completed: boolean;
  readonly legs: readonly RoadRoute[];
  readonly blockedAttempts: readonly BlockedRoadTraversal[];
  readonly totalElapsedSeconds: number | null;
  readonly totalDistanceMetres: number;
  readonly coverage: "exhaustive_within_horizon" | "bounded_alternatives";
};

/**
 * Evaluates a multi-leg car tour sequentially, ensuring a late car starts its subsequent leg late
 * ("A late car starts late; the plan stays") and re-evaluates every later encounter with closed
 * edges at its revised entry time.
 */
export function evaluateCarTour(
  graph: RoadGraph,
  legs: readonly CarTourLegRequest[],
  closures: readonly TimedClosure[] = [],
  options: RoadRouteOptions = {},
): CarTourResult {
  const routed: RoadRoute[] = [];
  const blocked: BlockedRoadTraversal[] = [];
  let earliestNextDeparture = -Infinity;
  let totalDistanceMetres = 0;
  let coverage: "exhaustive_within_horizon" | "bounded_alternatives" = "exhaustive_within_horizon";

  for (const leg of legs) {
    const actualDeparture = Math.max(leg.plannedDepartureSeconds, earliestNextDeparture);
    const res = routeDirectedRoad(
      graph,
      leg.originNode,
      leg.destinationNode,
      actualDeparture,
      closures,
      {
        ...options,
        latestArrivalSeconds: leg.latestArrivalSeconds ?? options.latestArrivalSeconds ?? null,
      },
    );
    blocked.push(...res.blockedAttempts);
    if (res.coverage === "bounded_alternatives") coverage = "bounded_alternatives";
    if (!res.route) {
      return {
        completed: false,
        legs: routed,
        blockedAttempts: blocked,
        totalElapsedSeconds: null,
        totalDistanceMetres,
        coverage,
      };
    }
    routed.push(res.route);
    totalDistanceMetres += res.route.distanceMetres;
    earliestNextDeparture = res.route.arrivalSeconds + (leg.minActivitySecondsBeforeNext ?? 0);
  }

  const totalElapsedSeconds = routed.reduce((sum, r) => sum + r.elapsedSeconds, 0);
  return {
    completed: true,
    legs: routed,
    blockedAttempts: blocked,
    totalElapsedSeconds,
    totalDistanceMetres,
    coverage,
  };
}

/**
 * Computes unweighted directed road edge entry counts before/after closures (never scales car
 * counts by person weights).
 */
export function buildRoadEdgeDeltas(
  graph: RoadGraph,
  baselineRoutes: readonly (RoadRoute | null)[],
  scenarioRoutes: readonly (RoadRoute | null)[],
  closures: readonly TimedClosure[],
): readonly RoadEdgeDelta[] {
  const baselineCounts = new Map<string, number>();
  const scenarioCounts = new Map<string, number>();
  const closedKeys = new Set(closures.map((c) => c.edgeKey));

  for (const route of baselineRoutes) {
    if (!route) continue;
    for (const step of route.traversals) {
      baselineCounts.set(step.edgeKey, (baselineCounts.get(step.edgeKey) ?? 0) + 1);
    }
  }
  for (const route of scenarioRoutes) {
    if (!route) continue;
    for (const step of route.traversals) {
      scenarioCounts.set(step.edgeKey, (scenarioCounts.get(step.edgeKey) ?? 0) + 1);
    }
  }

  const keys = new Set<string>([...closedKeys, ...baselineCounts.keys(), ...scenarioCounts.keys()]);
  const deltas: RoadEdgeDelta[] = [];
  for (const edgeKey of keys) {
    const b = baselineCounts.get(edgeKey) ?? 0;
    const s = scenarioCounts.get(edgeKey) ?? 0;
    const closed = closedKeys.has(edgeKey);
    if (!closed && b === s) continue;
    const edge = graph.edges.get(edgeKey);
    deltas.push({
      edgeKey,
      edgeName: edge?.name ?? edgeKey,
      directionLabel: edge?.directionLabel ?? "directed",
      closed,
      baselineEntries: b,
      scenarioEntries: s,
      deltaEntries: s - b,
    });
  }
  deltas.sort(
    (a, b) =>
      Number(b.closed) - Number(a.closed) ||
      Math.abs(b.deltaEntries) - Math.abs(a.deltaEntries) ||
      a.edgeKey.localeCompare(b.edgeKey),
  );
  return deltas;
}

function candidateNextEdges(
  graph: RoadGraph,
  node: string,
  prevEdgeKey: string | null,
): readonly { readonly edge: DirectedRoadEdge; readonly turnPenaltySeconds: number }[] {
  if (prevEdgeKey !== null) {
    const prev = graph.edges.get(prevEdgeKey);
    if (prev?.allowedNext) {
      const result: { edge: DirectedRoadEdge; turnPenaltySeconds: number }[] = [];
      for (const rule of prev.allowedNext) {
        const edge = graph.edges.get(rule.edgeKey);
        if (edge && edge.fromNode === node) {
          result.push({ edge, turnPenaltySeconds: rule.turnPenaltySeconds ?? 0 });
        }
      }
      return result;
    }
  }
  const edges = graph.outgoing.get(node) ?? [];
  return edges.map((edge) => ({ edge, turnPenaltySeconds: 0 }));
}

function compareStates(a: SearchState, b: SearchState): number {
  return (
    a.timeSeconds - b.timeSeconds ||
    a.distanceMetres - b.distanceMetres ||
    a.pathKey.localeCompare(b.pathKey)
  );
}

function heapPush(heap: SearchState[], item: SearchState): void {
  heap.push(item);
  let i = heap.length - 1;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (compareStates(heap[i]!, heap[parent]!) >= 0) break;
    const tmp = heap[parent]!;
    heap[parent] = heap[i]!;
    heap[i] = tmp;
    i = parent;
  }
}

function heapPop(heap: SearchState[]): SearchState | undefined {
  if (heap.length === 0) return undefined;
  const top = heap[0]!;
  const last = heap.pop()!;
  if (heap.length > 0) {
    heap[0] = last;
    let i = 0;
    for (;;) {
      const left = i * 2 + 1;
      const right = left + 1;
      let smallest = i;
      if (left < heap.length && compareStates(heap[left]!, heap[smallest]!) < 0) smallest = left;
      if (right < heap.length && compareStates(heap[right]!, heap[smallest]!) < 0) smallest = right;
      if (smallest === i) break;
      const tmp = heap[smallest]!;
      heap[smallest] = heap[i]!;
      heap[i] = tmp;
      i = smallest;
    }
  }
  return top;
}
