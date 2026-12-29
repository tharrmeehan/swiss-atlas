import { describe, expect, it } from "vitest";
import { emptySnapshot, MOVING, STANDING } from "../../src/features/mobility/engine/evaluate";
import { mercator, ORIGIN } from "../../src/features/mobility/data/timetable";
import { MINUTE_MS, parseRoads } from "../../src/features/roads/data/roads";
import { parseShard } from "../../src/features/roads/data/shard";
import { course, DriveEvaluator, type RunName } from "../../src/features/roads/engine/drives";
import { boundsOf, driveFeatures, drivePoints } from "../../src/features/roads/rendering/route";
import { classOfUse } from "../../src/features/roads/model";
import {
  IN_SHARD,
  records,
  roads,
  roadsFile,
  ROUTES,
  shardFile,
  SHARDS,
  shards,
  traversals,
} from "./sample";

const evaluator = (parts = [0, 1, 2]) => {
  const result = new DriveEvaluator(roads);
  for (const part of parts) result.add(shards[part]!);
  return result;
};
const at = (hour: number, minute: number, second = 0) =>
  (hour * 60 + minute) * MINUTE_MS + second * 1000;
const RUNS: RunName[] = ["free", "limited"];
const WINDOW = 15 * MINUTE_MS;

/** Deterministic, spread over the busy parts of the day, plus every moment something changes. */
function moments(): number[] {
  const edges = RUNS.flatMap((run) =>
    traversals(run).flatMap(({ enter, reach, ready, exit }) => [enter, reach, ready, exit]),
  );
  const random = Array.from({ length: 300 }, (_, index) => {
    const spread = (index * 7919) % 300;
    return (index % 2 ? at(7, 50) : at(16, 30)) + spread * 8_123;
  });
  return [...edges.flatMap((value) => [value - 1, value, value + 1]), ...random, 0, at(23, 59)];
}

describe("where cars are", () => {
  it("agrees with a slow reference at every edge of an interval and in between", () => {
    const drives = evaluator();
    const snapshot = emptySnapshot(1);
    for (const run of RUNS) {
      const all = traversals(run);
      for (const now of moments()) {
        const running = all.filter(({ enter, exit }) => enter <= now && now < exit);
        const totals = drives.snapshot(now, run, snapshot);
        const queue = running.filter(({ ready }) => now >= ready);
        expect(totals).toEqual({ driving: running.length, queueing: queue.length, missing: 0 });
        // One edge per car, never two and never none.
        expect(new Set(running.map(({ journey }) => journey)).size).toBe(running.length);
        const shown = Array.from(snapshot.trip.subarray(0, snapshot.count)).sort();
        const expected = running.filter(({ ready }) => now < ready);
        expect(shown).toEqual(expected.map(({ journey }) => journey).sort());
        for (const { journey, edge, ordinal, reach } of running) {
          const position = drives.locate(journey, now, run)!;
          expect(position).toMatchObject({ edge, ordinal });
          expect(position.state === "moving").toBe(now < reach);
          expect(position.place.state).toBe(now < reach ? MOVING : STANDING);
        }
      }
    }
  });

  it("gives the same answer whichever way a moment is reached", () => {
    const drives = evaluator();
    const now = at(8, 0, 11);
    const first = JSON.stringify(drives.locate(4, now, "limited"));
    for (const other of [0, at(23, 0), now + 1, now - 1]) drives.locate(4, other, "limited");
    expect(JSON.stringify(drives.locate(4, now, "limited"))).toBe(first);
  });

  it("moves evenly, stands while it waits, and faces the direction of travel", () => {
    const drives = evaluator();
    const start = at(7, 59);
    const x = (now: number, run: RunName = "free") => drives.locate(4, now, run)!.place;
    const point = (lon: number) => mercator(lon, 47.5).x - ORIGIN.x;
    // From the middle of segment 0, whose second half takes 30 seconds, going east.
    expect(x(start).x).toBeCloseTo(point(8.705), 8);
    expect(x(start + 15_000).x).toBeCloseTo(point(8.7075), 8);
    expect(x(start + 15_000).heading).toBeCloseTo(Math.PI / 2);
    // Then 4 seconds at the junction, and 20 more in the queue of the second run.
    for (const second of [30, 33.999]) {
      expect(x(start + second * 1000).x).toBeCloseTo(point(8.71), 8);
      expect(x(start + second * 1000).state).toBe(STANDING);
    }
    expect(x(start + 34_000 + 45_000).x).toBeCloseTo(point(8.7175), 8);
    expect(x(start + 34_000 + 19_000, "limited").x).toBeCloseTo(point(8.71), 8);
    expect(x(start + 54_000 + 45_000, "limited").x).toBeCloseTo(point(8.7175), 8);
    // Journey 1 comes back against the drawing.
    expect(drives.locate(1, at(16, 40, 10), "free")!.place.heading).toBeCloseTo(-Math.PI / 2);
  });

  it("starts where the car was left, and adds moving and waiting up to the journey", () => {
    const drives = evaluator();
    const { departure, arrival, planned, metres } = roads.journeys;
    for (const { journey } of ROUTES) {
      const end = drives.locate(journey, arrival[journey]!, "free")!;
      expect(end.metres).toBeCloseTo(metres[journey]!, 6);
      const driven = arrival[journey]! - departure[journey]! - end.waited;
      const moved = traversals("free")
        .filter((row) => row.journey === journey)
        .reduce((sum, { enter, reach }) => sum + reach - enter, 0);
      expect(driven).toBe(moved);
      expect(arrival[journey]!).toBeLessThanOrEqual(planned[journey]!);
    }
    const parked = drives.locate(0, at(12, 0), "free")!.place;
    const leaving = drives.locate(1, departure[1]!, "free")!.place;
    expect([parked.x, parked.y]).toEqual([leaving.x, leaving.y]);
  });

  it("counts who is early until the minute of the plan", () => {
    const drives = evaluator();
    const { arrival, planned } = roads.journeys;
    expect(drives.early(arrival[0]! - 1, "free")).toBe(0);
    expect(drives.early(arrival[0]!, "free")).toBe(1);
    expect(drives.early(planned[0]! - 1, "free")).toBe(2);
    expect(drives.early(planned[0]!, "free")).toBe(1);
  });
});

describe("parts of the day", () => {
  it("counts a journey in two files once, whichever comes first", () => {
    const now = at(8, 0, 5);
    const expected = JSON.stringify(evaluator().use(0, now, WINDOW, "free"));
    for (const parts of [[0], [1], [1, 0], [0, 1, 0]]) {
      const drives = evaluator(parts);
      expect(drives.snapshot(now, "free", emptySnapshot()).driving).toBe(2);
      expect(JSON.stringify(drives.use(0, now, WINDOW, "free"))).toBe(expected);
    }
  });

  it("knows who is missing while their file is not there", () => {
    const drives = evaluator([0]);
    const now = at(16, 41);
    expect(drives.snapshot(now, "free", emptySnapshot())).toEqual({
      driving: 2,
      queueing: 0,
      missing: 2,
    });
    expect(drives.locate(1, now, "free")).toBeNull();
    expect(drives.has(0)).toBe(true);
  });

  it("refuses files that do not belong together", () => {
    const [info] = SHARDS;
    const good = () => shardFile(0, IN_SHARD[0]!);
    expect(() => parseShard(shardFile(0, [0, 4], { build: "other" }), roads, info!)).toThrow(
      /build/,
    );
    expect(() => parseShard(shardFile(480, [0, 4]), roads, info!)).toThrow(/hours/);
    expect(() => parseShard(shardFile(0, [0]), roads, info!)).toThrow(/fit together/);
    expect(() => parseShard(shardFile(0, [0, 4], { lost: 1 }), roads, info!)).toThrow(
      /another time/,
    );
    expect(parseShard(good(), roads, info!).count).toBe(2);
    expect(() => parseRoads(roadsFile({ population: "other" }), records)).toThrow(/population/);
    // Eleven minutes for a trip planned for ten would put the resident in two places.
    expect(() => parseRoads(roadsFile({ spent: 660_000 }), records)).toThrow(/too late/);
  });
});

describe("how roads are used", () => {
  it("agrees with a slow reference for every edge", () => {
    const drives = evaluator();
    for (const run of RUNS) {
      const all = traversals(run);
      for (const now of moments()) {
        const from = now - WINDOW;
        const share = (row: (typeof all)[number], moment: number) =>
          Math.min(1, Math.max(0, (moment - row.enter) / (row.reach - row.enter)));
        const between = (row: (typeof all)[number]) =>
          row.metres * (share(row, now) - share(row, from));
        let entries = 0;
        for (const edge of [0, 1, 2, 3, 4, 7, 9]) {
          const own = all.filter((row) => row.edge === edge);
          const here = own.filter(({ enter, exit }) => enter <= now && now < exit);
          const use = drives.use(edge, now, WINDOW, run);
          expect(use.now).toBe(here.length);
          expect(use.waiting).toBe(here.filter(({ reach }) => now >= reach).length);
          expect(use.entries).toBe(own.filter(({ enter }) => from < enter && enter <= now).length);
          expect(use.metres).toBeCloseTo(
            own.reduce((sum, row) => sum + between(row), 0),
            6,
          );
          const queued = own.reduce(
            (sum, { ready, exit }) =>
              sum + Math.max(0, Math.min(now, exit) - Math.max(from, ready)),
            0,
          );
          expect(use.delay).toBe(queued);
          entries += use.entries;
        }
        let visited = 0;
        drives.forEachEntry(from, now, run, () => visited++);
        expect(visited).toBe(entries);
        expect(drives.metresBetween(from, now, run)).toBeCloseTo(
          all.reduce((sum, row) => sum + between(row), 0),
          6,
        );
      }
    }
  });

  it("tells directions and repeated visits apart", () => {
    const drives = evaluator();
    // Both cars go east over segment 0 in the morning, nobody goes west.
    expect(drives.use(0, at(8, 5), WINDOW, "free").entries).toBe(2);
    expect(drives.use(1, at(8, 5), WINDOW, "free").entries).toBe(0);
    // A window that ends before anybody enters, and one that begins right after.
    expect(drives.use(0, at(7, 59) - 1, WINDOW, "free").entries).toBe(0);
    expect(drives.use(0, at(8, 14), WINDOW, "free").entries).toBe(0);
    expect(drives.use(0, at(8, 14) - 1, WINDOW, "free").entries).toBe(2);
  });

  it("lists who waits in the second run only", () => {
    const drives = evaluator();
    const now = at(7, 59, 40);
    expect(drives.queues([0], now).get(0)).toEqual([4]);
    expect(drives.snapshot(now, "free", emptySnapshot()).queueing).toBe(0);
    expect(drives.arrival(4, "limited") - drives.arrival(4, "free")).toBe(20_000);
    expect(drives.arrival(0, "limited")).toBe(drives.arrival(0, "free"));
  });

  it("has a scale that does not depend on the time", () => {
    expect([0, 1, 2, 3, 4, 7, 8, 500].map(classOfUse)).toEqual([0, 1, 2, 2, 3, 3, 4, 4]);
  });

  it("counts cars through the day like single minutes do", () => {
    const drives = evaluator();
    for (const run of RUNS) {
      const day = course(roads, run);
      for (let minute = 0; minute < 1440; minute += 1) {
        const { driving } = drives.snapshot(minute * MINUTE_MS, run, emptySnapshot());
        expect(day[minute]).toBe(driving);
      }
    }
  });

  it("finds the next departures, and after the last one the first of the day", () => {
    const drives = evaluator();
    expect(drives.nextDepartures(at(8, 30))).toEqual([1, 5]);
    expect(drives.nextDepartures(at(16, 40))).toEqual([2]);
    expect(drives.nextDepartures(at(23, 0))).toEqual([0, 4]);
  });
});

describe("the route on the map", () => {
  it("follows the roads between its two ends without a gap", () => {
    const points = drivePoints(evaluator(), 3);
    // West along 3, west along 1, and half of 0.
    expect(points[0]![0]).toBeCloseTo(8.733, 6);
    expect(points.at(-1)![0]).toBeCloseTo(8.705, 6);
    const longitudes = points.map(([lon]) => lon!);
    expect(longitudes).toEqual([...longitudes].sort((a, b) => b - a));
    expect(boundsOf(points)[0]).toBeCloseTo(8.705, 6);
  });

  it("splits into what is behind and what lies ahead", () => {
    const points = drivePoints(evaluator(), 0);
    const parts = (done: number) =>
      driveFeatures(points, done)
        .features.filter(({ geometry }) => geometry.type === "LineString")
        .map(({ properties }) => (properties as { part: string }).part);
    expect(parts(0)).toEqual(["ahead"]);
    expect(parts(0.5)).toEqual(["ahead", "done"]);
    expect(parts(1)).toEqual(["done"]);
    const [ahead, done] = driveFeatures(points, 0.3).features.slice(2);
    const ends = (feature: typeof ahead) =>
      feature?.geometry.type === "LineString" ? feature.geometry.coordinates : [];
    expect(ends(done).at(-1)).toEqual(ends(ahead)[0]);
  });
});
