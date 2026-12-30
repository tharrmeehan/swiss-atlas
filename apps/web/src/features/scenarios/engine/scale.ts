/**
 * Seeded scalability harness for Scenario Lab (WP 11 · Section 11).
 *
 * Explicitly separates:
 * - population records (synthetic residents),
 * - timed leg events (10,000 / 100,000 / 1,000,000 tiers generated in chunks into typed arrays),
 * - concurrently active agents at one instant, and
 * - visible markers after viewport culling.
 *
 * Pure engine module: no React, no MapLibre.
 */

export type ScaleTierDataset = {
  readonly seed: number;
  readonly eventCount: number;
  readonly personCount: number;
  readonly serviceCount: number;
  readonly chunkSize: number;
  readonly bytesAllocated: number;
  /** Typed columns (Structure of Arrays, zero per-event JS object overhead). */
  readonly personId: Uint32Array;
  readonly serviceId: Uint32Array;
  readonly altServiceId: Uint32Array;
  readonly boardSec: Int32Array;
  readonly alightSec: Int32Array;
  readonly altDeltaSec: Int16Array;
  readonly lonE5: Int32Array;
  readonly latE5: Int32Array;
  /** CSR inverted index: serviceId -> event indices using that service. */
  readonly serviceFirst: Uint32Array;
  readonly serviceEvents: Uint32Array;
};

export type RecomputeSummary = {
  readonly targetServiceId: number;
  readonly affectedEvents: number;
  readonly changedPeople: number;
  readonly totalSignedDelaySeconds: number;
  readonly semanticDigest: string;
  readonly durationMs: number;
};

export type SeekBenchmark = {
  readonly seeks: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly meanActiveAgents: number;
};

export type ConcurrencySample = {
  readonly activeAgents: number;
  readonly evaluated: number;
  readonly culledOutsideViewport: number;
  readonly renderedMarkers: number;
  readonly aggregatedIntoClusters: number;
  readonly frameTimeMs: number;
};

export type TierBenchmarkReport = {
  readonly eventCount: number;
  readonly personCount: number;
  readonly serviceCount: number;
  readonly bytesAllocated: number;
  readonly affectedRatio: number;
  readonly generateMs: number;
  readonly fullCold: RecomputeSummary;
  readonly fullWarm: RecomputeSummary;
  readonly indexedCold: RecomputeSummary;
  readonly indexedWarm: RecomputeSummary;
  readonly digestsMatch: boolean;
  readonly speedupWarm: number;
  readonly seek: SeekBenchmark;
};

/**
 * Generates a coherent, deterministic tier of `eventCount` timed leg events in chunks of
 * `chunkSize` (default 10,000) into compact typed arrays, plus a CSR service->events index.
 */
export function generateScaleTier(
  eventCount: number,
  seed = 20241231,
  chunkSize = 10_000,
): ScaleTierDataset {
  const personCount = Math.max(1, Math.floor(eventCount / 2));
  const serviceCount = Math.max(64, Math.min(4000, Math.floor(eventCount / 25)));

  const personId = new Uint32Array(eventCount);
  const serviceId = new Uint32Array(eventCount);
  const altServiceId = new Uint32Array(eventCount);
  const boardSec = new Int32Array(eventCount);
  const alightSec = new Int32Array(eventCount);
  const altDeltaSec = new Int16Array(eventCount);
  const lonE5 = new Int32Array(eventCount);
  const latE5 = new Int32Array(eventCount);

  const counts = new Uint32Array(serviceCount);
  let state = seed >>> 0 || 1;
  const nextRand = (): number => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };

  for (let start = 0; start < eventCount; start += chunkSize) {
    const end = Math.min(eventCount, start + chunkSize);
    for (let i = start; i < end; i++) {
      const person = i >> 1;
      const legIndex = i & 1;
      const svc = nextRand() % serviceCount;
      const altSvc = (svc + 1) % serviceCount;
      // Morning commute leg (06:30–09:00) or evening return leg (16:30–19:00)
      const baseHourSec = legIndex === 0 ? 6.5 * 3600 : 16.5 * 3600;
      const board = Math.floor(baseHourSec + (nextRand() % 9000));
      const ride = 600 + (nextRand() % 2400);
      const delta = (nextRand() % 6 === 0 ? -1 : 1) * (300 + (nextRand() % 1200));

      personId[i] = person;
      serviceId[i] = svc;
      altServiceId[i] = altSvc;
      boardSec[i] = board;
      alightSec[i] = board + ride;
      altDeltaSec[i] = delta;
      // Spread across Swiss Mittelland corridor (lon 7.4–8.7, lat 46.9–47.6)
      lonE5[i] = 740_000 + (nextRand() % 130_000);
      latE5[i] = 4_690_000 + (nextRand() % 70_000);
      counts[svc] = counts[svc]! + 1;
    }
  }

  const serviceFirst = new Uint32Array(serviceCount + 1);
  for (let s = 0; s < serviceCount; s++) {
    serviceFirst[s + 1] = serviceFirst[s]! + counts[s]!;
  }
  const cursor = serviceFirst.slice();
  const serviceEvents = new Uint32Array(eventCount);
  for (let i = 0; i < eventCount; i++) {
    const s = serviceId[i]!;
    serviceEvents[cursor[s]!] = i;
    cursor[s] = cursor[s]! + 1;
  }

  const bytesAllocated =
    personId.byteLength +
    serviceId.byteLength +
    altServiceId.byteLength +
    boardSec.byteLength +
    alightSec.byteLength +
    altDeltaSec.byteLength +
    lonE5.byteLength +
    latE5.byteLength +
    serviceFirst.byteLength +
    serviceEvents.byteLength;

  return {
    seed,
    eventCount,
    personCount,
    serviceCount,
    chunkSize,
    bytesAllocated,
    personId,
    serviceId,
    altServiceId,
    boardSec,
    alightSec,
    altDeltaSec,
    lonE5,
    latE5,
    serviceFirst,
    serviceEvents,
  };
}

/** Reference full scan across every timed event (ground-truth semantic digest). */
export function recomputeFull(data: ScaleTierDataset, canceledServiceId: number): RecomputeSummary {
  const started = performance.now();
  let affected = 0;
  let totalDelay = 0;
  let hash = 0x811c9dc5;
  const changedPersons = new Set<number>();

  for (let i = 0; i < data.eventCount; i++) {
    if (data.serviceId[i]! !== canceledServiceId) continue;
    const delta = data.altDeltaSec[i]!;
    const person = data.personId[i]!;
    affected += 1;
    totalDelay += delta;
    changedPersons.add(person);
    hash = mixHash(hash, i, person, data.altServiceId[i]!, delta);
  }

  return {
    targetServiceId: canceledServiceId,
    affectedEvents: affected,
    changedPeople: changedPersons.size,
    totalSignedDelaySeconds: totalDelay,
    semanticDigest: (hash >>> 0).toString(16).padStart(8, "0"),
    durationMs: Number((performance.now() - started).toFixed(3)),
  };
}

/** Indexed recomputation touching only events linked to `canceledServiceId` via CSR index. */
export function recomputeIndexed(
  data: ScaleTierDataset,
  canceledServiceId: number,
): RecomputeSummary {
  const started = performance.now();
  const from = data.serviceFirst[canceledServiceId]!;
  const to = data.serviceFirst[canceledServiceId + 1]!;
  let affected = 0;
  let totalDelay = 0;
  let hash = 0x811c9dc5;
  const changedPersons = new Set<number>();

  for (let row = from; row < to; row++) {
    const i = data.serviceEvents[row]!;
    const delta = data.altDeltaSec[i]!;
    const person = data.personId[i]!;
    affected += 1;
    totalDelay += delta;
    changedPersons.add(person);
    hash = mixHash(hash, i, person, data.altServiceId[i]!, delta);
  }

  return {
    targetServiceId: canceledServiceId,
    affectedEvents: affected,
    changedPeople: changedPersons.size,
    totalSignedDelaySeconds: totalDelay,
    semanticDigest: (hash >>> 0).toString(16).padStart(8, "0"),
    durationMs: Number((performance.now() - started).toFixed(3)),
  };
}

/** Measures direct-seek latency (p50/p95) across `seeks` instants of the day. */
export function benchmarkSeeks(data: ScaleTierDataset, seeks = 60): SeekBenchmark {
  const times: number[] = [];
  let activeSum = 0;
  for (let k = 0; k < seeks; k++) {
    const instantSec = 6 * 3600 + Math.floor((k / seeks) * 14 * 3600);
    const t0 = performance.now();
    let active = 0;
    for (let i = 0; i < data.eventCount; i++) {
      if (data.boardSec[i]! <= instantSec && instantSec < data.alightSec[i]!) active += 1;
    }
    times.push(performance.now() - t0);
    activeSum += active;
  }
  times.sort((a, b) => a - b);
  const p50 = times[Math.floor(times.length * 0.5)] ?? 0;
  const p95 = times[Math.min(times.length - 1, Math.ceil(times.length * 0.95) - 1)] ?? 0;
  const max = times[times.length - 1] ?? 0;
  return {
    seeks,
    p50Ms: Number(p50.toFixed(3)),
    p95Ms: Number(p95.toFixed(3)),
    maxMs: Number(max.toFixed(3)),
    meanActiveAgents: Math.round(activeSum / Math.max(1, seeks)),
  };
}

/**
 * Independent concurrency benchmark separating evaluated, culled, aggregated and rendered marker
 * counts at one instant (never equates total events with simultaneously rendered markers).
 */
export function benchmarkConcurrency(
  activeCounts: readonly number[] = [1_000, 10_000, 50_000, 100_000],
  markerCap = 12_000,
): readonly ConcurrencySample[] {
  // Baden–Zürich corridor viewport (~35% of Mittelland bounding box)
  const minLon = 815_000;
  const maxLon = 865_000;
  const minLat = 4_730_000;
  const maxLat = 4_755_000;

  return activeCounts.map((count) => {
    const lon = new Int32Array(count);
    const lat = new Int32Array(count);
    let s = 0x12345678;
    for (let i = 0; i < count; i++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      lon[i] = 740_000 + (s % 130_000);
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      lat[i] = 4_690_000 + (s % 70_000);
    }

    const t0 = performance.now();
    let inView = 0;
    let culled = 0;
    for (let i = 0; i < count; i++) {
      const x = lon[i]!;
      const y = lat[i]!;
      if (x >= minLon && x <= maxLon && y >= minLat && y <= maxLat) inView += 1;
      else culled += 1;
    }
    const renderedMarkers = Math.min(inView, markerCap);
    const aggregatedIntoClusters = Math.max(0, inView - renderedMarkers);
    const frameTimeMs = Number((performance.now() - t0).toFixed(3));
    return {
      activeAgents: count,
      evaluated: count,
      culledOutsideViewport: culled,
      renderedMarkers,
      aggregatedIntoClusters,
      frameTimeMs,
    };
  });
}

/** Runs the full tier comparison (generation, full vs indexed cold/warm, digest check, seeks). */
export function runTierBenchmark(
  eventCount: number,
  seed = 20241231,
  seeks = 40,
): TierBenchmarkReport {
  const g0 = performance.now();
  const data = generateScaleTier(eventCount, seed);
  const generateMs = Number((performance.now() - g0).toFixed(2));
  const targetService = 0;

  const fullCold = recomputeFull(data, targetService);
  const indexedCold = recomputeIndexed(data, targetService);
  const fullWarm = recomputeFull(data, targetService);
  const indexedWarm = recomputeIndexed(data, targetService);
  const seek = benchmarkSeeks(data, seeks);

  const digestsMatch =
    fullCold.semanticDigest === indexedCold.semanticDigest &&
    fullCold.semanticDigest === fullWarm.semanticDigest &&
    fullCold.semanticDigest === indexedWarm.semanticDigest &&
    fullCold.affectedEvents === indexedCold.affectedEvents &&
    fullCold.totalSignedDelaySeconds === indexedCold.totalSignedDelaySeconds;

  const speedupWarm =
    indexedWarm.durationMs > 0
      ? Number((fullWarm.durationMs / indexedWarm.durationMs).toFixed(1))
      : fullWarm.durationMs > 0
        ? 999
        : 1;

  return {
    eventCount: data.eventCount,
    personCount: data.personCount,
    serviceCount: data.serviceCount,
    bytesAllocated: data.bytesAllocated,
    affectedRatio: Number((fullCold.affectedEvents / data.eventCount).toFixed(5)),
    generateMs,
    fullCold,
    fullWarm,
    indexedCold,
    indexedWarm,
    digestsMatch,
    speedupWarm,
    seek,
  };
}

function mixHash(
  hash: number,
  eventIdx: number,
  person: number,
  altService: number,
  delta: number,
): number {
  let h = hash;
  h = Math.imul(h ^ eventIdx, 0x01000193);
  h = Math.imul(h ^ person, 0x01000193);
  h = Math.imul(h ^ altService, 0x01000193);
  h = Math.imul(h ^ delta, 0x01000193);
  return h;
}
