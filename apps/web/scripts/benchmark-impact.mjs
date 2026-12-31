#!/usr/bin/env node
/**
 * Measures the calculations of Regional impact with the code the app ships.
 *
 *   pnpm --filter @swiss-atlas/web benchmark:impact
 *   pnpm --filter @swiss-atlas/web benchmark:impact -- --tiers 10000,100000,1000000
 *
 * The tiers are invented, paired trip records. They test the reducers only: nobody in them was
 * routed, and they are not a claim about how many people the pilot covers. The searches are measured
 * apart, on the published timetable.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { gunzipSync } from "node:zlib";
import { createServer } from "vite";

const flag = process.argv.indexOf("--tiers");
const tiers = (flag > 0 ? process.argv[flag + 1] : "10000,100000").split(",").map(Number);
if (!tiers.every((size) => Number.isInteger(size) && size > 0)) {
  console.error("--tiers takes whole numbers, separated by commas");
  process.exit(1);
}

const server = await createServer({
  root: join(import.meta.dirname, ".."),
  server: { middlewareMode: true, ws: false },
  appType: "custom",
  logLevel: "error",
});
const load = (path) => server.ssrLoadModule(`/src/${path}`);
const { footprintRows, toCsv, travelerRows } = await load("features/impact/engine/metrics.ts");
const { buildLedger } = await load("features/impact/engine/footprint.ts");
const { fnv1aHex } = await load("features/scenarios/engine/schema.ts");
const { default: example } = await load("features/impact/data/example.json");
const { parseImpact } = await load("features/impact/data/document.ts");
const reachEngine = await load("features/impact/engine/reach.ts");
const { parseTimetable } = await load("features/mobility/data/timetable.ts");
const { ServiceCalendar } = await load("features/mobility/engine/time.ts");

const { experiment, register } = parseImpact(example);
const ORIGINS = Array.from({ length: 200 }, (_, row) => ({ id: `Z${row}`, name: `Zone ${row}` }));

/** Two trips per person, about 5% of them changed. The same for every run. */
function generate(size) {
  let state = 20_241_231;
  const random = (limit) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % limit;
  };
  return Array.from({ length: size }, (_, row) => {
    const arrival = (420 + random(900)) * 60_000;
    const roll = random(1000);
    const outcome =
      roll < 940 ? "completed" : roll < 965 ? "lost" : roll < 975 ? "gained" : roll < 990 ? "incomplete" : roll < 995 ? "removed" : "unresolved"; // prettier-ignore
    const shift = random(20) === 0 ? (random(60) - 10) * 60_000 : 0;
    const leg = (metres) => [
      { label: "Line 1", mode: "rail", segments: [{ id: `r${random(5000)}`, metres }] },
    ];
    const [starts, ends] = [
      ["completed", "lost", "removed", "unresolved"].includes(outcome),
      ["completed", "gained"].includes(outcome),
    ];
    const metres = 2000 + random(60_000);
    return {
      demandId: `Q${row}`,
      person: `P${row >> 1}`,
      originId: ORIGINS[random(ORIGINS.length)].id,
      destination: "D",
      plannedMinute: 300 + random(1000),
      beforeMode: starts ? "rail" : "none",
      afterMode: ends ? "rail" : "none",
      outcome,
      changed: shift !== 0 || (starts !== ends && outcome !== "incomplete"),
      ...(starts ? { beforeArrival: arrival } : {}),
      ...(ends ? { afterArrival: arrival + shift } : {}),
      before: starts ? leg(metres) : [],
      after: ends ? leg(shift === 0 ? metres : metres + 500) : [],
    };
  });
}

const timed = (work) => {
  const start = performance.now();
  const result = work();
  return [result, performance.now() - start];
};
const milliseconds = (value) => `${value.toFixed(value < 10 ? 1 : 0)} ms`;

console.log(`Node ${process.version}, ${process.platform} ${process.arch}\n`);
console.log("Reducers over invented paired trips, 200 origins");
for (const size of tiers) {
  const [trips, generation] = timed(() => generate(size));
  const calculate = () => {
    const ledger = buildLedger(trips, register);
    return [
      ["travelers", travelerRows(ORIGINS, trips, {})],
      ["footprint", footprintRows(ORIGINS, ledger, register, {})],
    ]
      .map(([view, rows]) => toCsv(experiment, view, rows, 30, {}))
      .join("");
  };
  const [text, aggregation] = timed(calculate);
  const [again] = timed(calculate);
  if (again !== text) throw new Error("the same records gave other numbers");
  const { heapUsed, rss } = process.memoryUsage();
  console.log(
    [
      `${size.toLocaleString("en-CH").padStart(10)} trips, ${new Set(trips.map(({ person }) => person)).size.toLocaleString("en-CH")} people`,
      `made in ${milliseconds(generation)}`,
      `aggregated in ${milliseconds(aggregation)}`,
      `heap ${Math.round(heapUsed / 1e6)} MB, process ${Math.round(rss / 1e6)} MB`,
      `checksum ${fnv1aHex(text)}`,
    ].join(" · "),
  );
}

const file = (name) => readFileSync(join(import.meta.dirname, "../public/data", name));
const manifest = JSON.parse(file("transit.json"));
const calendar = new ServiceCalendar(manifest.timezone, manifest.firstDate, manifest.lastDate);
const [timetable, parsing] = timed(() =>
  parseTimetable(new Uint8Array(gunzipSync(file("transit-rail.bin"))).buffer, calendar.dayCount),
);
const [day, building] = timed(() =>
  reachEngine.buildRailDay(timetable, calendar, manifest.feedVersion, "2027-01-13"),
);
const stations = [...day.served];
const times = [];
let scanned = 0;
for (let index = 0; index < 1000; index++) {
  const origin = stations[(index * 7919) % stations.length];
  const departure = 5 * 3600 + ((index * 977) % (16 * 3600));
  const [search, took] = timed(() => reachEngine.searchReach(day, origin, departure));
  scanned += search.scanned;
  times.push(took);
}
times.sort((a, b) => a - b);
console.log(`\nSearches on the published timetable, ${manifest.feedVersion}, 13 January 2027`);
console.log(
  [
    `timetable read in ${milliseconds(parsing)}`,
    `day of ${day.connections.count.toLocaleString("en-CH")} connections built in ${milliseconds(building)}`,
    `1,000 searches to all ${stations.length.toLocaleString("en-CH")} stations: p50 ${times[499].toFixed(2)} ms, p95 ${times[949].toFixed(2)} ms`,
    `${Math.round(scanned / 1000).toLocaleString("en-CH")} connections each`,
  ].join(" · "),
);
await server.close();
