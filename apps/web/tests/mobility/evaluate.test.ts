import { describe, expect, it } from "vitest";
import {
  emptySnapshot,
  Evaluator,
  STANDING,
  type Snapshot,
} from "../../src/features/mobility/engine/evaluate";
import { mercator, ORIGIN } from "../../src/features/mobility/data/timetable";
import { PlaybackClock } from "../../src/features/mobility/engine/clock";
import { ServiceCalendar } from "../../src/features/mobility/engine/time";
import { calendar, LINE, parseFeed, STOPS, type Feed, type FeedTrip, type Point } from "./feed";
import { expected } from "./reference";

const base: Omit<Feed, "trips"> = { dayCount: 14, stops: STOPS, patterns: [LINE] };
const TRIP: FeedTrip = {
  pattern: 0,
  start: 480,
  days: [0],
  times: [
    [0, 0],
    [10, 13],
    [20, 20],
  ],
};
const MONDAY = calendar.midnight(0);
const minutes = (count: number) => count * 60_000;

function evaluator(feed: Feed, days = calendar, latestMinute = 2880): Evaluator {
  return new Evaluator(parseFeed(feed), days, latestMinute);
}

function at(engine: Evaluator, instant: number) {
  const snapshot = emptySnapshot(1);
  const totals = engine.snapshot(instant, snapshot);
  return { totals, vehicles: rows(snapshot) };
}

const rows = (snapshot: Snapshot) =>
  Array.from({ length: snapshot.count }, (_, row) => ({
    trip: snapshot.trip[row]!,
    day: snapshot.day[row]!,
    x: snapshot.x[row]!,
    y: snapshot.y[row]!,
    heading: snapshot.heading[row]!,
    state: snapshot.state[row]! === STANDING ? "standing" : "moving",
  }));

/** Distance to a place in metres, near enough at this latitude. */
function metres(vehicle: { x: number; y: number }, [lon, lat]: Point): number {
  const place = mercator(lon, lat);
  const scale = 40_075_017 * Math.cos((47 * Math.PI) / 180);
  return Math.hypot(vehicle.x + ORIGIN.x - place.x, vehicle.y + ORIGIN.y - place.y) * scale;
}

describe("position of one trip", () => {
  const engine = evaluator({ ...base, trips: [TRIP] });
  const eight = MONDAY + minutes(480);
  const one = (minute: number) => at(engine, eight + minutes(minute)).vehicles[0];

  it("starts exactly at the departure and ends exactly at the last arrival", () => {
    expect(at(engine, eight - 1).vehicles).toEqual([]);
    expect(metres(one(0)!, [8, 47])).toBeLessThan(0.1);
    expect(at(engine, eight + minutes(20) - 1).vehicles).toHaveLength(1);
    expect(at(engine, eight + minutes(20)).vehicles).toEqual([]);
  });

  it("covers half of the way in half of the time", () => {
    expect(metres(one(5)!, [8.05, 47])).toBeLessThan(0.1);
    expect(one(5)).toMatchObject({ state: "moving" });
    expect(one(5)?.heading).toBeCloseTo(Math.PI / 2);
  });

  it("stands at a stop from arrival until departure", () => {
    for (const minute of [10, 11.5, 12.999]) {
      expect(one(minute)?.state).toBe("standing");
      expect(metres(one(minute)!, [8.1, 47])).toBeLessThan(0.1);
    }
    expect(one(13)?.state).toBe("moving");
    expect(one(13)?.heading).toBeCloseTo(0);
  });

  it("runs only on its service days", () => {
    expect(at(engine, eight + minutes(1440 + 5)).vehicles).toEqual([]);
  });
});

describe("stops that share a published minute", () => {
  it("passes them one after the other within that minute", () => {
    const stops = [0, 1, 2, 3, 4].map((step) => ({
      number: 8500010 + step,
      name: `Halt ${step}`,
      at: [8 + step * 0.01, 47] as Point,
    }));
    const engine = evaluator({
      dayCount: 14,
      stops,
      patterns: [
        {
          stops: [0, 1, 2, 3, 4],
          legs: [0, 1, 2, 3].map((step) => ({ points: [stops[step]!.at, stops[step + 1]!.at] })),
        },
      ],
      trips: [
        {
          ...TRIP,
          times: [
            [0, 0],
            [1, 1],
            [1, 1],
            [1, 1],
            [2, 2],
          ],
        },
      ],
    });
    const lon = (second: number) =>
      (at(engine, MONDAY + minutes(480) + second * 1000).vehicles[0]!.x + ORIGIN.x) * 360 - 180;
    expect(lon(60)).toBeCloseTo(8.01, 5);
    expect(lon(80)).toBeCloseTo(8.02, 5);
    expect(lon(100)).toBeCloseTo(8.03, 5);
    const track = Array.from({ length: 120 }, (_, second) => lon(second));
    const steps = track.slice(1).map((value, index) => value - track[index]!);
    expect(Math.min(...steps)).toBeGreaterThan(0);
    expect(Math.max(...steps), "no jump over a stop").toBeLessThan(0.001);
  });
});

describe("unusual journeys", () => {
  it("keeps a trip after midnight on the service day it belongs to", () => {
    const late = { ...TRIP, start: 1435, days: [0] };
    const engine = evaluator({ ...base, trips: [late] });
    const after = at(engine, MONDAY + minutes(1440 + 1));
    expect(after.vehicles).toHaveLength(1);
    expect(after.vehicles[0]?.day).toBe(0);
  });

  it("looks back as many days as the timetable needs", () => {
    const long: FeedTrip = { ...TRIP, start: 2880 + 60 };
    const engine = evaluator({ ...base, trips: [long] }, calendar, 2880 + 80);
    expect(at(engine, MONDAY + minutes(2880 + 65)).vehicles).toHaveLength(1);
  });

  it("shows the same trip twice when two service days overlap", () => {
    const long: FeedTrip = {
      ...TRIP,
      days: [0, 1],
      times: [
        [0, 0],
        [1000, 1010],
        [2000, 2000],
      ],
    };
    const engine = evaluator({ ...base, trips: [long] });
    const { vehicles } = at(engine, MONDAY + minutes(480 + 1500));
    expect(vehicles.map((vehicle) => vehicle.day)).toEqual([0, 1]);
  });

  it("runs backwards along a line that is drawn forwards for the other direction", () => {
    const back = {
      stops: [2, 1, 0],
      legs: LINE.legs.toReversed().map((leg) => ({ points: leg!.points.toReversed() })),
    };
    const engine = evaluator({ ...base, patterns: [back], trips: [TRIP] });
    const [vehicle] = at(engine, MONDAY + minutes(480 + 5)).vehicles;
    expect(metres(vehicle!, [8.1, 47.025])).toBeLessThan(1);
    expect(Math.abs(vehicle!.heading)).toBeCloseTo(Math.PI);
  });

  it("calls twice at the start of a loop", () => {
    const loop = {
      stops: [0, 1, 0],
      legs: [LINE.legs[0]!, { points: [STOPS[1]!.at, STOPS[2]!.at, STOPS[0]!.at] }],
    };
    const engine = evaluator({ ...base, patterns: [loop], trips: [TRIP] });
    const [end] = at(engine, MONDAY + minutes(500) - 1).vehicles;
    expect(metres(end!, STOPS[0]!.at)).toBeLessThan(1);
  });

  it("counts but does not place a vehicle on a part without a path", () => {
    const gap = { stops: [0, 1, 2], legs: [LINE.legs[0]!, null] };
    const engine = evaluator({ ...base, patterns: [gap], trips: [TRIP] });
    expect(at(engine, MONDAY + minutes(480 + 5)).totals).toMatchObject({ moving: 1, unmapped: 0 });
    expect(at(engine, MONDAY + minutes(480 + 11)).totals).toMatchObject({ standing: 1 });
    const hidden = at(engine, MONDAY + minutes(480 + 15));
    expect(hidden.totals).toMatchObject({ moving: 0, unmapped: 1 });
    expect(hidden.vehicles).toEqual([]);
  });

  it("does not draw services that run only on request", () => {
    const engine = evaluator({ ...base, trips: [{ ...TRIP, onRequest: true }] });
    const { totals, vehicles } = at(engine, MONDAY + minutes(485));
    expect(totals).toEqual({ moving: 0, standing: 0, unmapped: 0, onRequest: 1 });
    expect(vehicles).toEqual([]);
  });

  it("copes with a leg of no length", () => {
    const still = {
      stops: [0, 0, 1],
      legs: [{ points: [STOPS[0]!.at, STOPS[0]!.at] }, LINE.legs[0]!],
    };
    const engine = evaluator({ ...base, patterns: [still], trips: [TRIP] });
    const [vehicle] = at(engine, MONDAY + minutes(485)).vehicles;
    expect(metres(vehicle!, STOPS[0]!.at)).toBeLessThan(0.1);
    expect(Number.isFinite(vehicle!.heading)).toBe(true);
  });

  it("follows the published wall clock time on the day the clocks change", () => {
    const spring = new ServiceCalendar("Europe/Berlin", "2027-03-27", "2027-03-30");
    const engine = evaluator({ ...base, dayCount: 4, trips: [{ ...TRIP, days: [1] }] }, spring);
    expect(at(engine, spring.at(1, 8, 5)).vehicles).toHaveLength(1);
    expect(at(engine, spring.at(1, 9, 5)).vehicles).toEqual([]);
  });
});

/** Repeatable pseudo-random numbers, so that a failure can be looked at again. */
function random(seed: number) {
  return () => {
    seed = (seed * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return seed / 4_294_967_296;
  };
}

function randomFeed(seed: number): Feed {
  const next = random(seed);
  const whole = (limit: number) => Math.floor(next() * limit);
  const place = (): Point => [8 + next() * 0.3, 46.8 + next() * 0.3];
  const stops = Array.from({ length: 12 }, (_, row) => ({
    number: 8500100 + row,
    name: `S${row}`,
    at: place(),
  }));
  const patterns = Array.from({ length: 8 }, () => {
    const calls = Array.from({ length: 2 + whole(7) }, () => whole(stops.length));
    return {
      stops: calls,
      legs: calls.slice(1).map((stop, row) =>
        next() < 0.15
          ? null
          : {
              points: [
                stops[calls[row]!]!.at,
                ...Array.from({ length: whole(4) }, place),
                stops[stop]!.at,
              ],
            },
      ),
    };
  });
  const trips = Array.from({ length: 80 }, () => {
    const pattern = whole(patterns.length);
    let clock = 0;
    const times = patterns[pattern]!.stops.map((_, row): [number, number] => {
      // Zero minutes between stops are common in the real timetable.
      const arrival = row === 0 ? 0 : clock + whole(4) * whole(12);
      clock = arrival + (next() < 0.3 ? whole(6) : 0);
      return [arrival, clock];
    });
    const days = Array.from({ length: 14 }, (_, day) => day).filter(() => next() < 0.6);
    return { pattern, times, days, start: whole(1700), onRequest: next() < 0.05 };
  });
  return { dayCount: 14, stops, patterns, trips };
}

describe("agreement with the reference", () => {
  it.each([1, 2, 3, 4, 5, 6])("finds the same vehicles in the same places (feed %i)", (seed) => {
    const feed = randomFeed(seed);
    const engine = evaluator(feed);
    const next = random(seed + 100);
    let compared = 0;
    for (let round = 0; round < 200; round++) {
      // Whole minutes too, because that is where the edges are.
      const minute = next() * 14 * 1440;
      const instant = MONDAY + minutes(round % 2 ? Math.floor(minute) : minute);
      const wanted = expected(feed, calendar, instant);
      const { totals, vehicles } = at(engine, instant);
      const placed = wanted.filter((item) => item.position !== null);
      expect(totals.unmapped).toBe(wanted.length - placed.length);
      const key = (item: { trip: number; day: number }) => `${item.trip}/${item.day}`;
      expect(new Set(vehicles.map(key)).size, "no trip appears twice").toBe(vehicles.length);
      expect(vehicles.map(key).sort()).toEqual(placed.map(key).sort());
      for (const item of placed) {
        const vehicle = vehicles.find((candidate) => key(candidate) === key(item))!;
        expect(vehicle.state).toBe(item.state);
        // 1e-8 of the world is 30 cm.
        expect(Math.abs(vehicle.x - item.position!.x)).toBeLessThan(1e-8);
        expect(Math.abs(vehicle.y - item.position!.y)).toBeLessThan(1e-8);
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(100);
  });

  it("gives the same picture after playing, pausing and seeking around as after a direct seek", () => {
    const feed = randomFeed(7);
    const target = MONDAY + minutes(3 * 1440 + 612) + 345;
    const fresh = at(evaluator(feed), target);

    const engine = evaluator(feed);
    const clock = new PlaybackClock(calendar.start, calendar.end, target - minutes(5));
    const reused = emptySnapshot(4);
    clock.setSpeed(300, 0);
    clock.play(0);
    for (let real = 0; real < 700; real += 16.7) engine.snapshot(clock.tick(real), reused);
    clock.seek(target + minutes(9 * 1440), 700);
    engine.snapshot(clock.tick(716), reused);
    clock.seek(calendar.start, 720);
    engine.snapshot(clock.tick(730), reused);
    clock.pause(740);
    clock.seek(target, 750);
    const totals = engine.snapshot(clock.tick(900), reused);
    expect({ totals, vehicles: rows(reused) }).toEqual(fresh);
  });
});
