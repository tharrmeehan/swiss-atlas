/**
 * WP 11 CI scaling verification: verifies full vs indexed semantic digest equality on 10,000
 * timed leg events, seek p95 latency and independent concurrency accounting.
 */
import { describe, expect, it } from "vitest";
import { benchmarkConcurrency, runTierBenchmark } from "../../src/features/scenarios/engine/scale";

describe("WP 11: scaling reference equality and concurrency accounting", () => {
  it("matches full and indexed semantic digests on 10,000 timed leg events", () => {
    const report = runTierBenchmark(10_000, 20241231, 30);
    expect(report.eventCount).toBe(10_000);
    expect(report.personCount).toBe(5_000);
    expect(report.digestsMatch).toBe(true);
    expect(report.indexedWarm.affectedEvents).toBe(report.fullWarm.affectedEvents);
    expect(report.indexedWarm.totalSignedDelaySeconds).toBe(
      report.fullWarm.totalSignedDelaySeconds,
    );
    expect(report.seek.p95Ms).toBeLessThan(150);
  });

  it("separates evaluated, culled, rendered and aggregated counts across active-agent tiers", () => {
    const samples = benchmarkConcurrency([1_000, 10_000, 50_000], 12_000);
    expect(samples).toHaveLength(3);
    for (const sample of samples) {
      expect(
        sample.culledOutsideViewport + sample.renderedMarkers + sample.aggregatedIntoClusters,
      ).toBe(sample.evaluated);
      expect(sample.renderedMarkers).toBeLessThanOrEqual(12_000);
    }
  });
});
