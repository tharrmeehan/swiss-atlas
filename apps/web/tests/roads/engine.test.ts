import { describe, expect, it } from "vitest";
import { parseCars } from "../../src/features/roads/data/cars";
import { roadName } from "../../src/features/roads/data/names";
import { parseDelays, parseNetwork, parseUse, waitAt } from "../../src/features/roads/data/network";
import { describeDrive, locate, placeAt } from "../../src/features/roads/engine/drive";
import { Fleet, pointOn, type Box, type RunName } from "../../src/features/roads/engine/fleet";
import {
  cars,
  carsFile,
  CARS,
  delays,
  delaysFile,
  DRIVER,
  HOURS,
  network,
  networkFile,
  OUTSIDER,
  reference,
  ROUTES,
  stretches,
  useFile,
} from "./sample";

const HOUR = 3_600_000;
const EVERYWHERE: Box = { left: -1, top: -1, right: 1, bottom: 1 };
const RUNS: RunName[] = ["jams", "free"];
const STATES = ["moving", "junction", "queue"];
const fleet = (hour: number, run: RunName) => new Fleet(network, delays, cars(hour), run);

/** Moments of an hour, with every change of state and the instants around it. */
function moments(hour: number, run: RunName): number[] {
  const changes = (HOURS[hour] ?? []).flatMap((index) =>
    stretches(ROUTES[index]!, run).flatMap(({ from, to }) => [from, to]),
  );
  return [...changes.flatMap((at) => [at - 1, at, at + 1]), ...changes.map((at) => at + 7331)]
    .filter((at) => at >= hour * HOUR && at < (hour + 1) * HOUR)
    .sort((a, b) => a - b);
}

function expectReference(result: ReturnType<Fleet["frame"]>, now: number, run: RunName) {
  const wanted = reference(now, run);
  expect(result.driving).toBe(wanted.length);
  expect(result.waiting).toBe(wanted.filter(({ state }) => state === "queue").length);
  expect(result.count).toBe(wanted.length);
  for (const car of wanted) {
    const row = result.person.findIndex(
      (person, index) => person === car.person && result.trip[index] === car.trip,
    );
    expect(STATES[result.state[row]!]).toBe(car.state);
    const point = { x: 0, y: 0 };
    pointOn(network, car.edge, car.share, point);
    expect(result.places[row * 4 + 2]).toBeCloseTo(point.x, 9);
    expect(result.places[row * 4 + 3]).toBeCloseTo(point.y, 9);
  }
}

describe("the fleet", () => {
  it.each(RUNS)("agrees with a slow reference at every change of state (%s)", (run) => {
    for (const hour of Object.keys(HOURS).map(Number)) {
      const going = fleet(hour, run);
      for (const now of moments(hour, run)) {
        // Going on from the last moment, and starting from nothing.
        expectReference(going.frame(now, now, EVERYWHERE), now, run);
        expectReference(fleet(hour, run).frame(now, now, EVERYWHERE), now, run);
      }
      for (const now of moments(hour, run).reverse()) {
        expectReference(going.frame(now, now, EVERYWHERE), now, run);
      }
    }
  });

  it("gives both hours the same state at their common edge", () => {
    const [before, after] = [8 * HOUR - 1, 8 * HOUR];
    const early = fleet(7, "jams").frame(before, before, EVERYWHERE);
    const late = fleet(8, "jams").frame(after, after, EVERYWHERE);
    expect([...early.person]).toEqual([...late.person]);
    expect(late.places[0]).toBeCloseTo(early.places[0]!, 6);
  });

  it("joins one frame to the next, and leaves out who arrives in between", () => {
    const run = "free";
    const all = fleet(16, run);
    const start = 1000 * 60_000 + 6000;
    const first = all.frame(start, start + 5000, EVERYWHERE);
    const second = all.frame(start + 5000, start + 10_000, EVERYWHERE);
    expect([...second.places.slice(0, 2)]).toEqual([...first.places.slice(2, 4)]);
    const [arrival] = ROUTES.filter(({ trip, person }) => person === OUTSIDER && trip === 1).map(
      (route) => stretches(route, run).at(-1)!.to,
    );
    const last = all.frame(arrival! - 1000, arrival! + 1000, EVERYWHERE);
    expect(last.driving).toBe(2);
    expect([...last.person.slice(0, last.count)]).toEqual([DRIVER]);
  });

  it("draws only what is in the box, but counts everybody", () => {
    const now = 1000 * 60_000 + 10_000;
    const nowhere = fleet(16, "jams").frame(now, now, { left: 0.5, top: 0.5, right: 1, bottom: 1 });
    expect(nowhere).toMatchObject({ driving: 2, count: 0 });
  });

  it("finds drives, and somebody to follow", () => {
    const all = fleet(7, "jams");
    expect(all.find(OUTSIDER, 0)).toBe(1);
    expect(all.find(OUTSIDER, 1)).toBe(-1);
    expect(all.find(99, 0)).toBe(-1);
    const now = 480 * 60_000 - 1000;
    const found = new Set([0, 1, 2, 3].map((turn) => all.pick(now, turn, null)?.person));
    expect(found).toEqual(new Set([DRIVER, OUTSIDER]));
    expect(all.pick(479 * 60_000, 0, null)).toBeNull();
    // Without anybody in view, anybody will do.
    expect(all.pick(now, 0, { left: 0.5, top: 0.5, right: 1, bottom: 1 })).not.toBeNull();
  });
});

describe("a single drive", () => {
  const nameOf = (segment: number) => roadName(network, segment);
  const drive = describeDrive(network, delays, cars(7), 0, nameOf);

  it("has every road with the times of both runs", () => {
    expect([...drive.edges]).toEqual([0, 2, 7]);
    for (const run of RUNS) {
      expect(drive[run].arrival).toBe(stretches(ROUTES[0]!, run).at(-1)!.to);
    }
    expect(drive.jams.arrival).toBeGreaterThan(drive.free.arrival);
    expect(drive.metres.at(-1)).toBeCloseTo(400 + 1200 + 150);
    expect(drive.steps).toEqual([
      { name: "Dorfstrasse", metres: 1600 },
      { name: "A1, A4", metres: 150 },
    ]);
  });

  it.each(RUNS)("is where the fleet has it (%s)", (run) => {
    for (const hour of [7, 8]) {
      for (const now of moments(hour, run)) {
        const wanted = reference(now, run).find(({ person }) => person === DRIVER);
        if (!wanted) continue;
        const here = locate(drive, now, run);
        const point = { x: 0, y: 0 };
        pointOn(network, wanted.edge, wanted.share, point);
        expect(STATES[here.state]).toBe(wanted.state);
        expect(here.x).toBeCloseTo(point.x, 8);
        expect(here.y).toBeCloseTo(point.y, 8);
      }
    }
  });

  it("stands at its ends before and after", () => {
    const [before, after] = [locate(drive, 0, "jams"), locate(drive, 9 * HOUR, "jams")];
    expect(before).toMatchObject({ metres: 0, waited: 0 });
    expect(after.metres).toBeCloseTo(1750);
    expect(after.waited).toBe(drive.jams.arrival - drive.free.arrival);
  });

  it("points east, also on a road drawn the other way", () => {
    expect(placeAt(drive, 100).heading).toBeCloseTo(Math.PI / 2);
    expect(placeAt(drive, 1700).heading).toBeCloseTo(Math.PI / 2);
  });
});

describe("waits", () => {
  it("lie on straight lines between the middles of the bins, in whole milliseconds", () => {
    const middle = 8 * HOUR + 150_000;
    expect(waitAt(delays, 2, middle)).toBe(30_000);
    expect(waitAt(delays, 2, middle + 150_000)).toBe(45_000);
    expect(waitAt(delays, 2, middle + 300_001)).toBe(59_999);
    expect(waitAt(delays, 2, 0)).toBe(0);
    expect(waitAt(delays, 2, 30 * HOUR)).toBe(0);
    expect(waitAt(delays, 0, middle)).toBe(0);
  });
});

describe("files", () => {
  it("of another build or hour are refused", () => {
    expect(() => parseCars(carsFile(7, "other"), network, 7)).toThrow(/another build/);
    expect(() => parseCars(carsFile(7), network, 8)).toThrow(/another hour/);
    expect(() => parseDelays(delaysFile("other"), network)).toThrow(/another build/);
    expect(() => parseUse(useFile(7, "other"), network, 7)).toThrow(/another build/);
    expect(() => parseUse(useFile(7), network, 8)).toThrow(/another hour/);
  });

  it("give roads their names, shapes and use", () => {
    expect(parseNetwork(networkFile()).buildId).toBe(CARS);
    expect([0, 2, 3].map((segment) => roadName(network, segment))).toEqual([
      "Dorfstrasse",
      "Residential street",
      "A1, A4",
    ]);
    expect([...parseUse(useFile(7), network, 7)]).toEqual([120, 0, 2, 0, 0, 0, 0, 0]);
  });
});
