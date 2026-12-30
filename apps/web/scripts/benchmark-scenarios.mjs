#!/usr/bin/env node
/**
 * Standalone CLI scaling benchmark for Scenario Lab (WP 11 · Section 11).
 *
 * Examples:
 *   pnpm --filter @swiss-atlas/web benchmark:scenarios                     # verified 10k + 100k tiers
 *   pnpm --filter @swiss-atlas/web benchmark:scenarios -- --tiers 1000000  # ready-to-run 1M stress tier
 */
import { performance } from "node:perf_hooks";

const args = process.argv.slice(2);
const tiersFlag = args.indexOf("--tiers");
const tiers =
  tiersFlag >= 0 && args[tiersFlag + 1]
    ? args[tiersFlag + 1].split(",").map((v) => Number(v.trim()))
    : [10_000, 100_000];

for (const n of tiers) {
  if (!Number.isInteger(n) || n <= 0) {
    console.error(`Invalid tier size: ${n}`);
    process.exit(1);
  }
}

// Inline mirrors of `src/features/scenarios/engine/scale.ts` so the CLI runs directly under Node
// without a TypeScript transpilation step.
function generateTier(eventCount, seed = 20241231, chunkSize = 10_000) {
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
  const nextRand = () => {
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
      const baseHourSec = legIndex === 0 ? 23400 : 59400;
      const board = baseHourSec + (nextRand() % 9000);
      personId[i] = person;
      serviceId[i] = svc;
      altServiceId[i] = (svc + 1) % serviceCount;
      boardSec[i] = board;
      alightSec[i] = board + 600 + (nextRand() % 2400);
      altDeltaSec[i] = (nextRand() % 6 === 0 ? -1 : 1) * (300 + (nextRand() % 1200));
      lonE5[i] = 740_000 + (nextRand() % 130_000);
      latE5[i] = 4_690_000 + (nextRand() % 70_000);
      counts[svc] += 1;
    }
  }
  const serviceFirst = new Uint32Array(serviceCount + 1);
  for (let s = 0; s < serviceCount; s++) serviceFirst[s + 1] = serviceFirst[s] + counts[s];
  const cursor = serviceFirst.slice();
  const serviceEvents = new Uint32Array(eventCount);
  for (let i = 0; i < eventCount; i++) {
    const s = serviceId[i];
    serviceEvents[cursor[s]++] = i;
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
    eventCount,
    personCount,
    serviceCount,
    bytesAllocated,
    personId,
    serviceId,
    altServiceId,
    boardSec,
    alightSec,
    altDeltaSec,
    serviceFirst,
    serviceEvents,
  };
}

function mixHash(h, a, b, c, d) {
  h = Math.imul(h ^ a, 0x01000193);
  h = Math.imul(h ^ b, 0x01000193);
  h = Math.imul(h ^ c, 0x01000193);
  h = Math.imul(h ^ d, 0x01000193);
  return h;
}

function runFull(data, target) {
  const t0 = performance.now();
  let affected = 0;
  let totalDelay = 0;
  let hash = 0x811c9dc5;
  const people = new Set();
  for (let i = 0; i < data.eventCount; i++) {
    if (data.serviceId[i] !== target) continue;
    affected += 1;
    totalDelay += data.altDeltaSec[i];
    people.add(data.personId[i]);
    hash = mixHash(hash, i, data.personId[i], data.altServiceId[i], data.altDeltaSec[i]);
  }
  return {
    affected,
    people: people.size,
    totalDelay,
    digest: (hash >>> 0).toString(16).padStart(8, "0"),
    ms: Number((performance.now() - t0).toFixed(3)),
  };
}

function runIndexed(data, target) {
  const t0 = performance.now();
  const from = data.serviceFirst[target];
  const to = data.serviceFirst[target + 1];
  let affected = 0;
  let totalDelay = 0;
  let hash = 0x811c9dc5;
  const people = new Set();
  for (let r = from; r < to; r++) {
    const i = data.serviceEvents[r];
    affected += 1;
    totalDelay += data.altDeltaSec[i];
    people.add(data.personId[i]);
    hash = mixHash(hash, i, data.personId[i], data.altServiceId[i], data.altDeltaSec[i]);
  }
  return {
    affected,
    people: people.size,
    totalDelay,
    digest: (hash >>> 0).toString(16).padStart(8, "0"),
    ms: Number((performance.now() - t0).toFixed(3)),
  };
}

function measureSeeks(data, seeks = 60) {
  const times = [];
  for (let k = 0; k < seeks; k++) {
    const instant = 21600 + Math.floor((k / seeks) * 50400);
    const t0 = performance.now();
    let active = 0;
    for (let i = 0; i < data.eventCount; i++) {
      if (data.boardSec[i] <= instant && instant < data.alightSec[i]) active += 1;
    }
    times.push({ ms: performance.now() - t0, active });
  }
  const sorted = times.map((t) => t.ms).sort((a, b) => a - b);
  return {
    seeks,
    p50Ms: Number(sorted[Math.floor(sorted.length * 0.5)].toFixed(3)),
    p95Ms: Number(
      sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)].toFixed(3),
    ),
    meanActive: Math.round(times.reduce((s, t) => s + t.active, 0) / seeks),
  };
}

function measureConcurrency(counts = [1_000, 10_000, 50_000, 100_000], markerCap = 12_000) {
  return counts.map((count) => {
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
      if (lon[i] >= 815_000 && lon[i] <= 865_000 && lat[i] >= 4_730_000 && lat[i] <= 4_755_000) {
        inView += 1;
      } else {
        culled += 1;
      }
    }
    const rendered = Math.min(inView, markerCap);
    return {
      activeAgents: count,
      evaluated: count,
      culledOutsideViewport: culled,
      renderedMarkers: rendered,
      aggregatedIntoClusters: Math.max(0, inView - rendered),
      frameTimeMs: Number((performance.now() - t0).toFixed(3)),
    };
  });
}

const results = [];
for (const tier of tiers) {
  const g0 = performance.now();
  const data = generateTier(tier);
  const generateMs = Number((performance.now() - g0).toFixed(2));
  const fullCold = runFull(data, 0);
  const indexedCold = runIndexed(data, 0);
  const fullWarm = runFull(data, 0);
  const indexedWarm = runIndexed(data, 0);
  const seek = measureSeeks(data, 60);
  const mem = process.memoryUsage();
  const digestsMatch =
    fullCold.digest === indexedCold.digest &&
    fullCold.digest === fullWarm.digest &&
    fullCold.digest === indexedWarm.digest;
  if (!digestsMatch) {
    console.error(`Digest mismatch at tier ${tier}:`, { fullCold, indexedCold });
    process.exit(1);
  }
  results.push({
    eventCount: data.eventCount,
    personCount: data.personCount,
    serviceCount: data.serviceCount,
    typedArrayMB: Number((data.bytesAllocated / (1024 * 1024)).toFixed(2)),
    heapUsedMB: Number((mem.heapUsed / (1024 * 1024)).toFixed(1)),
    rssMB: Number((mem.rss / (1024 * 1024)).toFixed(1)),
    generateMs,
    affectedEvents: fullCold.affected,
    affectedRatio: Number((fullCold.affected / data.eventCount).toFixed(5)),
    fullColdMs: fullCold.ms,
    fullWarmMs: fullWarm.ms,
    indexedColdMs: indexedCold.ms,
    indexedWarmMs: indexedWarm.ms,
    digestsMatch,
    digest: fullCold.digest,
    seekP50Ms: seek.p50Ms,
    seekP95Ms: seek.p95Ms,
    meanActiveAtSeek: seek.meanActive,
  });
}

const concurrency = measureConcurrency();
console.log(
  JSON.stringify(
    {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      tiers: results,
      concurrency,
    },
    null,
    2,
  ),
);
