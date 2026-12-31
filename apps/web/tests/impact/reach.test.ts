import { describe, expect, it } from "vitest";
import { lv95 } from "../../src/features/impact/engine/distance";
import { ReachHost } from "../../src/features/impact/engine/host";
import {
  buildRailDay,
  itineraryTo,
  NEVER,
  NO_EDITS,
  overlayOf,
  searchReach,
  type RailDay,
  type SupplyEdits,
} from "../../src/features/impact/engine/reach";
import { publishedMinutes } from "../../src/features/mobility/engine/journey";
import { ServiceCalendar } from "../../src/features/mobility/engine/time";
import { calendar, encodeFeed, parseFeed, type Feed, type FeedTrip } from "../mobility/feed";

const STATIONS = 8;
const NUMBERS = Array.from({ length: STATIONS }, (_, index) => 8_500_001 + index);
const stops: Feed["stops"] = NUMBERS.map((number, index) => ({
  number,
  name: `S${index}`,
  at: [8 + index / 100, 47],
}));
const DATE = "2027-01-05";

/** Trains as lists of [station, arrival, departure] in service minutes. */
type Train = { calls: [number, number, number][]; days?: number[] } & Partial<FeedTrip>;
const feedOf = (trains: Train[], extra: Feed["stops"] = []): Feed => ({
  dayCount: 14,
  stops: [...stops, ...extra],
  patterns: trains.map(({ calls }) => ({
    stops: calls.map(([station]) => station),
    legs: calls.slice(1).map(() => null),
  })),
  trips: trains.map(({ calls, days, ...rest }, pattern) => ({
    pattern,
    start: calls[0]![1],
    times: calls.map(([, arrival, departure]) => [
      arrival - calls[0]![1],
      departure - calls[0]![1],
    ]),
    days: days ?? [1],
    ...rest,
  })),
});
const dayOf = (trains: Train[], extra?: Feed["stops"]) =>
  buildRailDay(parseFeed(feedOf(trains, extra)), calendar, "f", DATE);
const id = (trip: number, date = DATE) => `f:rail:${trip}:${date}`;
const edits = (change: Partial<SupplyEdits>): SupplyEdits => ({ ...NO_EDITS, ...change });
const minutes = (day: RailDay, origin: number, at: number, change?: Partial<SupplyEdits>) => {
  const overlay = change ? overlayOf(day, edits(change)) : undefined;
  const { elapsed } = searchReach(day, NUMBERS[origin]!, at * 60, overlay);
  return NUMBERS.map((number) => {
    const row = day.rowOf.get(number);
    const seconds = row === undefined ? NEVER : elapsed[row]!;
    return seconds === NEVER ? null : seconds / 60;
  });
};

const LINE: Train = { calls: [[0, 480, 480], [1, 490, 492], [2, 500, 500]] }; // prettier-ignore

describe("a search", () => {
  it("counts from the requested departure, with the wait for the first train", () => {
    expect(minutes(dayOf([LINE]), 0, 470).slice(0, 4)).toEqual([0, 20, 30, null]);
  });

  it("takes a train that leaves at the requested second, but none before", () => {
    const day = dayOf([LINE]);
    expect(minutes(day, 0, 480)[2]).toBe(20);
    expect(minutes(day, 0, 480 + 1 / 60)[2]).toBeNull();
  });

  it("needs four minutes to change, and none to stay aboard", () => {
    const onward = (at: number): Train => ({ calls: [[1, at, at], [3, at + 10, at + 10]] }); // prettier-ignore
    expect(minutes(dayOf([LINE, onward(493)]), 0, 480)[3]).toBeNull();
    expect(minutes(dayOf([LINE, onward(494)]), 0, 480)[3]).toBe(24);
  });

  it("changes as often as it helps", () => {
    const hops = [0, 1, 2, 3, 4].map((at): Train => ({
      calls: [
        [at, 480 + at * 10, 480 + at * 10],
        [at + 1, 485 + at * 10, 485 + at * 10],
      ],
    }));
    const day = dayOf(hops);
    expect(minutes(day, 0, 480)[5]).toBe(45);
    const search = searchReach(day, NUMBERS[0]!, 480 * 60);
    const way = itineraryTo(day, NUMBERS[0]!, NUMBERS[5]!, 480 * 60, search)!;
    expect(way.transfers).toBe(4);
    expect(way.elapsedSeconds).toBe(way.waitSeconds + way.rideSeconds);
  });

  it("waits at the start instead of going back to meet the same train", () => {
    const back: Train = { calls: [[1, 481, 481], [0, 485, 485]] }; // prettier-ignore
    const through: Train = { calls: [[0, 492, 492], [1, 497, 498], [2, 510, 510]] }; // prettier-ignore
    const day = dayOf([back, through]);
    const search = searchReach(day, NUMBERS[1]!, 480 * 60);
    const way = itineraryTo(day, NUMBERS[1]!, NUMBERS[2]!, 480 * 60, search)!;
    expect(way.elapsedSeconds).toBe(1800);
    expect(way.legs.map((leg) => leg.boardStopNumber)).toEqual([NUMBERS[1]]);
  });

  it("does not change across two numbers, but across platforms of one", () => {
    const twin: Feed["stops"] = [{ number: NUMBERS[1]!, name: "S1", at: [8.01, 47.001] }];
    const other: Train = { calls: [[STATIONS, 500, 500], [3, 510, 510]] }; // prettier-ignore
    const day = dayOf([LINE, other], twin);
    expect(day.stations.filter((number) => number === NUMBERS[1])).toHaveLength(1);
    expect(minutes(day, 0, 480)[3]).toBe(30);
  });

  it("respects closed doors and leaves out trains on request", () => {
    expect(minutes(dayOf([{ ...LINE, closed: [0, 2, 0] }]), 0, 480).slice(1, 3)).toEqual([
      null,
      20,
    ]);
    expect(minutes(dayOf([{ ...LINE, closed: [1, 0, 0] }]), 0, 480)[2]).toBeNull();
    const onRequest = dayOf([{ ...LINE, onRequest: true }]);
    expect(onRequest.served.size).toBe(0);
  });

  it("follows the calendar and trains past midnight", () => {
    expect(minutes(dayOf([{ ...LINE, days: [2] }]), 0, 480)[2]).toBeNull();
    // 24:10 of the evening before is 00:10 of this day.
    const night: Train = { calls: [[0, 1450, 1450], [1, 1460, 1460]], days: [0] }; // prettier-ignore
    expect(minutes(dayOf([night]), 0, 0)[1]).toBe(20);
    // 23:50 runs into the next day, where a train of that day takes over.
    const late: Train = { calls: [[0, 1430, 1430], [1, 1445, 1445]] }; // prettier-ignore
    const next: Train = { calls: [[1, 20, 20], [2, 30, 30]], days: [2] }; // prettier-ignore
    expect(minutes(dayOf([late, next]), 0, 1425)[2]).toBe(45);
  });

  it("keeps wall clock times when the clocks change", () => {
    const spring = new ServiceCalendar("Europe/Berlin", "2027-03-22", "2027-04-04");
    const feed = feedOf([{ ...LINE, days: [6] }]);
    const day = buildRailDay(parseFeed(feed), spring, "f", "2027-03-28");
    // 08:00 is only seven hours after midnight on that day.
    const { elapsed } = searchReach(day, NUMBERS[0]!, 7 * 3600);
    expect(elapsed[day.rowOf.get(NUMBERS[2]!)!]).toBe(1200);
    expect(day.epoch + 7 * 3600_000).toBe(spring.at(6, 8, 0));
  });

  it("proves nothing beyond the end of the timetable", () => {
    const last = dayOf([]);
    const feed = parseFeed(feedOf([{ ...LINE, days: [13] }]));
    const end = buildRailDay(feed, calendar, "f", "2027-01-17");
    expect(searchReach(end, NUMBERS[0]!, 23 * 3600).proven).toBe(3600);
    expect(searchReach(last, NUMBERS[0]!, 0).proven).toBe(0);
  });

  it("knows what it has not looked at when it is stopped early", () => {
    const day = dayOf([LINE, { calls: [[0, 520, 520], [3, 525, 525]] }]); // prettier-ignore
    const stopped = searchReach(day, NUMBERS[0]!, 480 * 60, undefined, { maxConnections: 2 });
    expect(stopped.elapsed[day.rowOf.get(NUMBERS[2]!)!]).toBe(1200);
    expect(stopped.elapsed[day.rowOf.get(NUMBERS[3]!)!]).toBe(NEVER);
    // The next train leaves after 40 minutes, so everything earlier is known.
    expect(stopped.proven).toBe(40 * 60 - 1);
  });
});

describe("a changed train", () => {
  const later: Train = { calls: [[0, 510, 510], [1, 520, 520], [2, 530, 530]] }; // prettier-ignore

  it("disappears from every station it served, and only on its day", () => {
    const day = dayOf([LINE, later]);
    expect(minutes(day, 0, 480)[2]).toBe(20);
    expect(minutes(day, 0, 480, { canceled: [id(0)] })[2]).toBe(50);
    expect(minutes(day, 1, 485, { canceled: [id(0)] })[2]).toBe(45);
    expect(() => overlayOf(day, edits({ canceled: [id(0, "2027-01-06")] }))).toThrow(
      /does not run/,
    );
    expect(() => overlayOf(day, edits({ canceled: ["g:rail:0:2027-01-05"] }))).toThrow(
      /does not run/,
    );
  });

  it("runs late from the stop where it is held", () => {
    const day = dayOf([LINE]);
    const late = (fromStopSequence: number) =>
      minutes(day, 0, 480, {
        delays: [[id(0), { fromStopSequence, delaySeconds: 600 }]],
      }).slice(1, 3);
    expect(late(0)).toEqual([20, 30]);
    // Held at the second stop: it still arrives there on time.
    expect(late(1)).toEqual([10, 30]);
  });

  it("can be an extra one, named as hypothetical", () => {
    const day = dayOf([LINE]);
    const extra = edits({
      additions: [
        { templateTripInstanceId: id(0), newTripInstanceId: "hyp", departureShiftSeconds: -300 },
      ],
    });
    const overlay = overlayOf(day, extra);
    const search = searchReach(day, NUMBERS[0]!, 475 * 60, overlay);
    const way = itineraryTo(day, NUMBERS[0]!, NUMBERS[2]!, 475 * 60, search, overlay)!;
    expect(way.elapsedSeconds).toBe(1200);
    expect(way.legs[0]).toMatchObject({ hypothetical: true, tripInstanceId: "hyp" });
  });

  it("changes nothing when nothing is changed", () => {
    const day = dayOf([LINE, later]);
    const plain = searchReach(day, NUMBERS[0]!, 480 * 60);
    expect(searchReach(day, NUMBERS[0]!, 480 * 60, overlayOf(day, NO_EDITS))).toEqual(plain);
  });
});

/** Tries every train again and again until nothing improves. Slow, but nothing to get wrong. */
function reference(feed: Feed, origin: number, at: number, canceled: number): (number | null)[] {
  const timetable = parseFeed(feed);
  const start = calendar.midnight(1) + at * 60_000;
  const best = new Map<number, number>([[NUMBERS[origin]!, start]]);
  for (let improved = true; improved;) {
    improved = false;
    for (let trip = 0; trip < timetable.trips.count; trip++) {
      if (trip === canceled) continue;
      let aboard = false;
      const pattern = timetable.journeys.pattern[timetable.trips.journey[trip]!]!;
      const first = timetable.patterns.first[pattern]!;
      const length = timetable.patterns.first[pattern + 1]! - first;
      for (let position = 0; position < length; position++) {
        const stop = timetable.stops.number[timetable.patterns.stop[first + position]!]!;
        const [arrival, departure] = publishedMinutes(timetable, calendar, trip, 1, position);
        if (aboard && arrival < (best.get(stop) ?? Infinity)) {
          best.set(stop, arrival);
          improved = true;
        }
        const ready = (best.get(stop) ?? Infinity) + (stop === NUMBERS[origin] ? 0 : 240_000);
        if (ready <= departure) aboard = true;
      }
    }
  }
  return NUMBERS.map((number) => {
    const arrival = best.get(number);
    return arrival === undefined || arrival > start + 24 * 3600_000
      ? null
      : (arrival - start) / 60_000;
  });
}

describe("against a reference that tries everything", () => {
  let state = 7;
  const random = (limit: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 8) % limit;
  };

  it("agrees on 60 random timetables, with and without a canceled train", () => {
    let reached = 0;
    let changed = 0;
    for (let round = 0; round < 60; round++) {
      // Trips are numbered by pattern, and every train has its own.
      const trains = Array.from({ length: 14 }, (): Train => {
        let clock = 480 + random(90);
        const calls: Train["calls"] = [];
        let station = random(STATIONS);
        for (let stop = 0; stop < 2 + random(4); stop++) {
          const leaves = clock + random(3);
          calls.push([station, clock, leaves]);
          clock = leaves + random(12);
          station = (station + 1 + random(STATIONS - 1)) % STATIONS;
        }
        return { calls };
      });
      const feed = feedOf(trains);
      const day = buildRailDay(parseFeed(feed), calendar, "f", DATE);
      const canceled = random(14);
      const origin = random(STATIONS);
      const plain = minutes(day, origin, 480);
      const without = minutes(day, origin, 480, { canceled: [id(canceled)] });
      expect(plain).toEqual(reference(feed, origin, 480, -1));
      expect(without).toEqual(reference(feed, origin, 480, canceled));
      reached += plain.filter((value) => value !== null).length;
      changed += Number(plain.join() !== without.join());
    }
    // Otherwise the comparison would prove little.
    expect(reached).toBeGreaterThan(150);
    expect(changed).toBeGreaterThan(5);
  });
});

describe("the host", () => {
  const open = async (trains: Train[]) => {
    const host = new ReachHost(() => Promise.resolve(encodeFeed(feedOf(trains))));
    await host.open({
      path: "",
      timezone: calendar.timezone,
      firstDate: calendar.date(0),
      lastDate: calendar.date(13),
      feedVersion: "f",
    });
    return host;
  };
  const request = (canceled: string[], at = 480) => ({
    serviceDate: DATE,
    departure: calendar.midnight(1) + at * 60_000,
    origins: [NUMBERS[0]!, NUMBERS[7]!],
    candidates: NUMBERS,
    edits: edits({ canceled }),
  });

  it("keeps a destination that loses all its trains in the inventory", async () => {
    const host = await open([LINE]);
    const answer = (await host.reach(request([id(0)])))!;
    // The first station is only left from, so nobody can arrive there.
    expect(answer.destinations).toEqual([NUMBERS[1], NUMBERS[2]]);
    expect([...answer.before.seconds.slice(0, 2)]).toEqual([600, 1200]);
    expect([...answer.after.seconds.slice(0, 2)]).toEqual([NEVER, NEVER]);
    expect(Math.min(...answer.after.proven.slice(0, 2))).toBeGreaterThan(3600);
    // No train ever stops at the second origin: unknown, not out of reach.
    expect([...answer.before.proven.slice(2)]).toEqual([0, 0]);
  });

  it("drops an older question and answers the newest", async () => {
    const host = await open([LINE]);
    const [first, second] = await Promise.all([
      host.reach(request([id(0)])),
      host.reach(request([], 470)),
    ]);
    expect(first).toBeNull();
    expect(second?.before.seconds[0]).toBe(1200);
    expect(second?.after).toEqual(second?.before);
  });

  it("explains a lost destination with the way of before", async () => {
    const host = await open([LINE]);
    const { departure, serviceDate, edits: change } = request([id(0)]);
    const way = await host.path({
      serviceDate,
      departure,
      edits: change,
      origin: NUMBERS[0]!,
      destination: NUMBERS[2]!,
    });
    expect(way.before?.legs.map((leg) => leg.tripInstanceId)).toEqual([id(0)]);
    expect(way.after).toBeNull();
  });

  it("reports a train it does not know instead of ignoring it", async () => {
    const host = await open([LINE]);
    await expect(host.reach(request([id(9)]))).rejects.toThrow(/does not run/);
  });
});

it("measures in the Swiss grid", () => {
  // The old observatory in Bern, the origin of the grid.
  const [east, north] = lv95(7.438632, 46.951083);
  expect(Math.hypot(east - 2_600_000, north - 1_200_000)).toBeLessThan(1);
});
