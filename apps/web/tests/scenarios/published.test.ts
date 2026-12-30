/**
 * Verifies Scenario Lab against the real installed 2027 Swiss rail timetable and synthetic population
 * in the Baden–Mägenwil–Zürich pilot corridor on Wednesday 2027-01-13.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { transitManifestSchema } from "../../src/domain/contracts";
import { parseTimetable } from "../../src/features/mobility/data/timetable";
import { ServiceCalendar } from "../../src/features/mobility/engine/time";
import { parseRecords } from "../../src/features/population/data/records";
import { parseNetwork } from "../../src/features/roads/data/network";
import {
  buildPilotBaseline,
  PILOT_DEFAULT_DATE,
  PILOT_DEFAULT_SEED,
} from "../../src/features/scenarios/engine/pilot";
import { runScenario } from "../../src/features/scenarios/engine/replan";
import {
  buildRoadGraphFromNetwork,
  routeDirectedRoad,
} from "../../src/features/scenarios/engine/roads";

const file = (name: string) => readFileSync(join(import.meta.dirname, "../../public/data", name));
const unzip = (bytes: Uint8Array) => new Uint8Array(gunzipSync(bytes)).buffer;

const transitManifest = transitManifestSchema.parse(JSON.parse(file("transit.json").toString()));
const calendar = new ServiceCalendar(
  transitManifest.timezone,
  transitManifest.firstDate,
  transitManifest.lastDate,
);
const rail = parseTimetable(unzip(file("transit-rail.bin")), calendar.dayCount);
const records = parseRecords(unzip(file("population.bin")));

describe("published pilot scenario baseline and cancellation", () => {
  const baseline = buildPilotBaseline(
    rail,
    calendar,
    records,
    transitManifest.feedVersion,
    PILOT_DEFAULT_DATE,
    { firstDate: transitManifest.firstDate, lastDate: transitManifest.lastDate },
  );

  it("assigns real synthetic commuters to real scheduled departures on 2027-01-13", () => {
    expect(baseline.demands.length).toBeGreaterThan(1000);
    expect(baseline.services.length).toBeGreaterThan(100);
    expect(baseline.suggestedService).not.toBeNull();
    expect(baseline.suggestedService!.riders).toBeGreaterThanOrEqual(5);
  });

  it("is strictly invariant under a no-op scenario", () => {
    const res = runScenario(baseline, {
      schemaVersion: 1,
      baselineId: baseline.baselineId,
      serviceDate: PILOT_DEFAULT_DATE,
      timeZone: "Europe/Zurich",
      noticePolicy: "advance",
      seed: PILOT_DEFAULT_SEED,
      interventions: [],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.metrics.changedDemands).toBe(0);
    expect(res.metrics.directlyExposedDemands).toBe(0);
    expect(res.metrics.lostCompletion).toBe(0);
    expect(res.serviceDeltas).toEqual([]);
  });

  it("cancels the suggested morning peak departure and replans real commuters", () => {
    const target = baseline.suggestedService!;
    const res = runScenario(baseline, {
      schemaVersion: 1,
      baselineId: baseline.baselineId,
      serviceDate: PILOT_DEFAULT_DATE,
      timeZone: "Europe/Zurich",
      noticePolicy: "advance",
      seed: PILOT_DEFAULT_SEED,
      title: `Cancel ${target.routeName}`,
      interventions: [
        { id: "cancel-01", kind: "cancel_trip", tripInstanceId: target.tripInstanceId },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const m = res.metrics;
    // Partition conservation: every demand appears in exactly one bucket.
    expect(
      m.completedBoth +
        m.lostCompletion +
        m.gainedCompletion +
        m.incompleteBoth +
        m.removedDemand +
        m.unresolved,
    ).toBe(m.totalDemands);

    expect(m.directlyExposedDemands).toBe(target.riders);
    expect(m.changedDemands).toBeGreaterThanOrEqual(target.riders);

    // Canceled service must have zero scenario boardings.
    const canceledRow = res.serviceDeltas.find((d) => d.tripInstanceId === target.tripInstanceId);
    expect(canceledRow).toMatchObject({
      canceled: true,
      baselineBoardings: target.riders,
      scenarioBoardings: 0,
      deltaBoardings: -target.riders,
    });

    // At least one replacement service gains boardings, and every affected rider has an explanation.
    expect(res.serviceDeltas.some((d) => d.deltaBoardings > 0)).toBe(true);
    expect(res.affectedOutcomes.length).toBeGreaterThan(0);
    for (const outcome of res.affectedOutcomes) {
      expect(outcome.explanation.length).toBeGreaterThan(10);
      expect(outcome.firstDivergence).not.toBeNull();
    }
  });

  it("delays the suggested morning peak departure by 10 minutes and recomputes downstream transfers", () => {
    const target = baseline.suggestedService!;
    const beforeCalls = baseline.index.byInstanceId.get(target.tripInstanceId)!.calls.map((c) => ({
      arrivalMs: c.arrivalMs,
      departureMs: c.departureMs,
    }));

    const res = runScenario(baseline, {
      schemaVersion: 1,
      baselineId: baseline.baselineId,
      serviceDate: PILOT_DEFAULT_DATE,
      timeZone: "Europe/Zurich",
      noticePolicy: "advance",
      seed: PILOT_DEFAULT_SEED,
      title: `Delay ${target.routeName} +10 min`,
      interventions: [
        {
          id: "delay-01",
          kind: "delay_trip",
          tripInstanceId: target.tripInstanceId,
          fromStopSequence: 0,
          delaySeconds: 600,
        },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const m = res.metrics;
    expect(m.directlyExposedDemands).toBe(target.riders);
    expect(
      m.completedBoth +
        m.lostCompletion +
        m.gainedCompletion +
        m.incompleteBoth +
        m.removedDemand +
        m.unresolved,
    ).toBe(m.totalDemands);
    expect(res.delayedTrips.get(target.tripInstanceId)?.delaySeconds).toBe(600);
    expect(res.experiment.baselineId).toBe(baseline.baselineId);
    expect(res.diagnostics.totalInputs).toBe(m.totalDemands);

    // The frozen baseline stop calls must remain completely unmutated.
    const afterCalls = baseline.index.byInstanceId.get(target.tripInstanceId)!.calls.map((c) => ({
      arrivalMs: c.arrivalMs,
      departureMs: c.departureMs,
    }));
    expect(afterCalls).toEqual(beforeCalls);
  });

  const networkPath = join(import.meta.dirname, "../../public/data/full/network.bin");
  it.skipIf(!existsSync(networkPath))(
    "slices the installed road network and blocks a directed edge inside its closure window",
    () => {
      const network = parseNetwork(unzip(readFileSync(networkPath)));
      // Pick the first used two-way segment with outgoing turns for a local directed-closure check.
      const included = new Set<number>();
      let targetEdge = -1;
      for (let edge = 0; edge < Math.min(network.used * 2, 2000); edge++) {
        if (network.time[edge]! === 0) continue;
        included.add(edge);
        if (targetEdge < 0 && network.time[edge ^ 1]! > 0) targetEdge = edge;
      }
      expect(targetEdge).toBeGreaterThanOrEqual(0);
      const graph = buildRoadGraphFromNetwork(network, included);
      const seedEdge = graph.edges.get(`net:${network.buildId}:${targetEdge}`)!;
      const openRun = routeDirectedRoad(graph, seedEdge.fromNode, seedEdge.toNode, 8 * 3600, []);
      expect(openRun.route).not.toBeNull();
      const edgeKey = openRun.route!.edgeKeys[0]!;
      const edge = graph.edges.get(edgeKey)!;

      const closedRun = routeDirectedRoad(graph, edge.fromNode, edge.toNode, 8 * 3600, [
        { id: "close-real-edge", edgeKey, startSeconds: 8 * 3600, endSeconds: 8 * 3600 + 1800 },
      ]);
      expect(closedRun.blockedAttempts.some((b) => b.edgeKey === edgeKey)).toBe(true);
      if (closedRun.route) {
        expect(closedRun.route.edgeKeys).not.toContain(edgeKey);
      }

      // Reverse direction remains unaffected during the one-way closure.
      if (edge.reverseEdgeKey) {
        const reverseEdge = graph.edges.get(edge.reverseEdgeKey)!;
        const revRun = routeDirectedRoad(
          graph,
          reverseEdge.fromNode,
          reverseEdge.toNode,
          8 * 3600 + 600,
          [{ id: "close-real-edge", edgeKey, startSeconds: 8 * 3600, endSeconds: 8 * 3600 + 1800 }],
        );
        expect(revRun.route).not.toBeNull();
      }
    },
  );
});
