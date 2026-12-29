import { describe, expect, it } from "vitest";
import { ORIGIN, mercator } from "../../src/features/mobility/data/timetable";
import { emptySnapshot } from "../../src/features/mobility/engine/evaluate";
import { degrees } from "../../src/features/mobility/rendering/route";
import { parseRegion } from "../../src/features/walking/data/region";
import { WalkEvaluator } from "../../src/features/walking/engine/walks";
import { walkFeatures } from "../../src/features/walking/rendering/way";
import { records, regionFile } from "./sample";

const region = parseRegion(regionFile(), records);
const evaluator = new WalkEvaluator(region, records);

const at = (person: number, minute: number) => {
  const found = evaluator.locate(person, minute);
  if (found.state === "unknown") return null;
  const [lon, lat] = degrees(found.place.x, found.place.y);
  return [found.state, Number(lon.toFixed(4)), Number(lat.toFixed(4))];
};
const walking = (minute: number) => {
  const snapshot = emptySnapshot(1);
  evaluator.snapshot(minute, snapshot);
  return Array.from({ length: snapshot.count }, (_, row) => [
    records.trip.person[snapshot.trip[row]!]!,
    snapshot.x[row]!,
    snapshot.y[row]!,
  ]);
};

describe("reading a region", () => {
  it("joins the lines of a way in the direction they are used", () => {
    const { first, along } = region.ways.shapes;
    expect(Array.from(first)).toEqual([0, 4, 6]);
    expect(along[0]).toBe(0);
    expect(region.ways.metres[0]).toBe(800);
    expect(region.lines.id(1)).toBe("10111213-1415-1617-1819-1a1b1c1d1e1f");
  });

  it("refuses walks of another build, of other communes and unknown outcomes", () => {
    expect(() => parseRegion(regionFile({ build: "other" }), records)).toThrow("another build");
    // Trip 0 is made in Zürich, trip 6 leaves the commune.
    expect(() => parseRegion(regionFile({ rows: [0, 3, 4, 5, 8, 9] }), records)).toThrow("inside");
    expect(() => parseRegion(regionFile({ rows: [2, 3, 4, 5, 6, 9] }), records)).toThrow("inside");
    expect(() => parseRegion(regionFile({ rows: [2, 3, 4, 5, 8, 999] }), records)).toThrow();
    expect(() => parseRegion(regionFile({ status: [0, 0, 1, 0, 0, 9] }), records)).toThrow(
      "status",
    );
    expect(() => parseRegion(regionFile({ status: [0, 0, 0, 0, 0, 2] }), records)).toThrow(
      "no way",
    );
  });
});

describe("a walk", () => {
  it("starts at the departure, keeps to the corner and ends at the arrival", () => {
    expect(at(1, 479.99)).toEqual(["at_activity", 8.7, 47.5]);
    expect(at(1, 480)).toEqual(["walking", 8.7, 47.5]);
    // East first, then north: never straight across.
    const [, lon, lat] = at(1, 482) ?? [];
    expect(lon).toBeGreaterThan(8.7);
    expect(lat).toBe(47.5);
    const [, after, north] = at(1, 488) ?? [];
    expect(after).toBe(8.71);
    expect(north).toBeGreaterThan(47.5);
    expect(at(1, 489.999)?.[0]).toBe("walking");
    expect(at(1, 490)).toEqual(["at_activity", 8.71, 47.51]);
  });

  it("leads back along the same way", () => {
    expect(at(1, 999)).toEqual(["at_activity", 8.71, 47.51]);
    expect(at(1, 1005)).toEqual(at(1, 485));
    expect(at(1, 1010)).toEqual(["at_activity", 8.7, 47.5]);
    const heading = (minute: number) => {
      const found = evaluator.locate(1, minute);
      return found.state === "walking" ? found.place.heading : NaN;
    };
    expect(Math.abs(heading(1005) - heading(485))).toBeCloseTo(Math.PI);
  });

  it("leaves the place unknown around trips without a route", () => {
    // Resident 2 makes a trip without a route and then walks home.
    expect(at(2, 100)).toBeNull();
    expect(at(2, 605)).toBeNull();
    expect(at(2, 650)?.[0]).toBe("at_activity");
    expect(at(2, 705)?.[0]).toBe("walking");
    expect(at(2, 720)?.[0]).toBe("at_activity");
    // Residents 3 and 4 have no walk at all.
    for (const minute of [0, 485, 700, 1439]) {
      expect(at(3, minute)).toBeNull();
      expect(at(4, minute)).toBeNull();
    }
  });

  it("covers distance evenly with time", () => {
    const metres = (minute: number) => {
      const found = evaluator.locate(1, minute);
      return found.state === "walking" ? found.share * found.walk.metres : NaN;
    };
    expect(metres(481)).toBeCloseTo(80);
    expect(metres(485.5)).toBeCloseTo(440);
  });
});

describe("everybody on a walk", () => {
  it("is counted from departure to arrival, once each", () => {
    expect([479, 480, 489, 490, 499, 500].map((minute) => evaluator.count(minute))).toEqual([
      0, 1, 1, 1, 1, 0,
    ]);
    // One arrives in the minute in which the other leaves.
    expect(walking(490).map(([person]) => person)).toEqual([5]);
  });

  it("is where the single resident is", () => {
    for (const minute of [480, 484.2, 489.9, 495.5, 705, 1001.25]) {
      for (const [person, x, y] of walking(minute)) {
        const found = evaluator.locate(person!, minute);
        expect(found.state).toBe("walking");
        if (found.state === "walking") {
          expect(found.place.x).toBeCloseTo(x!, 9);
          expect(found.place.y).toBeCloseTo(y!, 9);
        }
      }
    }
  });

  it("does not depend on what was asked before", () => {
    const first = walking(485.4);
    walking(1005);
    walking(20);
    expect(walking(485.4)).toEqual(first);
  });

  it("is nobody outside the day", () => {
    for (const minute of [-1, 1440, 2000, NaN]) expect(evaluator.count(minute)).toBe(0);
  });

  it("offers whoever walks, or else the next to leave", () => {
    const people = (minute: number) =>
      evaluator.candidates(minute).map((walk) => records.trip.person[region.walks.trip[walk]!]);
    expect(people(485)).toEqual([1]);
    expect(people(500)).toEqual([2]);
    expect(people(1100)).toEqual([1]);
  });
});

it("draws the way in walking direction with both ends", () => {
  const [start, end, line] = walkFeatures(region, 1).features;
  const { x, y } = mercator(8.71, 47.51);
  expect(start?.geometry).toEqual({
    type: "Point",
    coordinates: [expect.closeTo(8.71, 5), expect.closeTo(47.51, 5)],
  });
  expect(end?.properties).toEqual({ end: "destination" });
  expect(line?.geometry.type === "LineString" && line.geometry.coordinates).toHaveLength(4);
  expect(x - ORIGIN.x).toBeCloseTo(region.ways.shapes.x[3]!, 7);
  expect(y - ORIGIN.y).toBeCloseTo(region.ways.shapes.y[3]!, 7);
});
