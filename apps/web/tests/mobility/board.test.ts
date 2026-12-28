import { describe, expect, it } from "vitest";
import { activity, ACTIVITY_MINUTES, StopIndex } from "../../src/features/mobility/engine/board";
import { describeJourney, progressAt } from "../../src/features/mobility/engine/journey";
import { calendar, LINE, parseFeed, STOPS, type FeedTrip } from "./feed";

const trip = (change: Partial<FeedTrip>): FeedTrip => ({
  pattern: 0,
  start: 480,
  days: [0, 1],
  times: [
    [0, 0],
    [10, 13],
    [20, 20],
  ],
  headsign: "Cestadt via Beheim",
  ...change,
});
const timetable = parseFeed({
  dayCount: 14,
  stops: STOPS,
  patterns: [LINE],
  trips: [trip({}), trip({ start: 1435, days: [0] }), trip({ start: 600, days: [1] })],
});
const index = new StopIndex(timetable);
const HOUR = 3_600_000;
const list = (number: number, kind: "departures" | "arrivals", instant: number, hours = 2) =>
  index.next(number, kind, calendar, instant, hours * HOUR).map((row) => {
    const { hour, minute } = calendar.local(row.time);
    return `${hour}:${String(minute).padStart(2, "0")} ${row.place}`;
  });

describe("station board", () => {
  it("lists departures from the simulated time on, in order", () => {
    expect(list(8500001, "departures", calendar.at(1, 7, 59), 24)).toEqual([
      "8:00 Cestadt via Beheim",
      "10:00 Cestadt via Beheim",
    ]);
  });

  it("uses departure and arrival times where they differ", () => {
    expect(list(8500002, "departures", calendar.at(0, 8, 0))).toEqual(["8:13 Cestadt via Beheim"]);
    expect(list(8500002, "arrivals", calendar.at(0, 8, 0))).toEqual(["8:10 Adorf"]);
  });

  it("keeps a departure for the whole minute it is published for", () => {
    const eight = calendar.at(0, 8, 0);
    expect(list(8500001, "departures", eight + 59_000)).toHaveLength(1);
    expect(list(8500001, "departures", eight + 60_000)).toHaveLength(0);
  });

  it("has no arrivals at the first stop and no departures from the last", () => {
    expect(list(8500001, "arrivals", calendar.at(0, 7, 0), 24)).toEqual([]);
    expect(list(8500003, "departures", calendar.at(0, 7, 0), 24)).toEqual([]);
  });

  it("includes trips of the evening before", () => {
    expect(list(8500003, "arrivals", calendar.at(1, 0, 5))).toEqual(["0:15 Adorf"]);
  });

  it("leaves out departures nobody may board and arrivals nobody may leave", () => {
    const closed = parseFeed({
      dayCount: 14,
      stops: STOPS,
      patterns: [LINE],
      trips: [trip({ closed: [0, 1, 0] }), trip({ start: 500, closed: [0, 2, 0] })],
    });
    const board = new StopIndex(closed);
    const count = (kind: "departures" | "arrivals") =>
      board.next(8500002, kind, calendar, calendar.at(0, 8, 0), HOUR).map(({ trip }) => trip);
    expect(count("departures")).toEqual([1]);
    expect(count("arrivals")).toEqual([0]);
    expect(describeJourney(closed, calendar, 0, 0)?.calls[1]).toMatchObject({
      boarding: false,
      alighting: true,
    });
  });

  it("tells a stop without service from one that is not in the timetable", () => {
    expect(index.serves(8500001)).toBe(true);
    expect(index.serves(8599999)).toBe(false);
  });
});

describe("journey", () => {
  it("gives published minutes and the service day", () => {
    const journey = describeJourney(timetable, calendar, 2, 0);
    expect(journey?.serviceDate).toBe("2027-01-04");
    expect(calendar.local(journey!.destination.arrival)).toMatchObject({
      date: "2027-01-05",
      hour: 0,
      minute: 15,
    });
  });

  it("does not exist on days without service or beyond the table", () => {
    expect(describeJourney(timetable, calendar, 2, 1)).toBeNull();
    expect(describeJourney(timetable, calendar, 99, 0)).toBeNull();
  });

  it("knows where it is before, during and after", () => {
    const journey = describeJourney(timetable, calendar, 0, 0)!;
    const state = (hour: number, minute: number) =>
      progressAt(timetable, calendar, journey, calendar.at(0, hour, minute));
    expect(state(7, 59).state).toBe("before");
    expect(state(8, 5)).toMatchObject({ state: "moving", index: 0, next: { name: "Beheim" } });
    expect(state(8, 12)).toMatchObject({ state: "standing", call: { name: "Beheim" } });
    expect(state(8, 20).state).toBe("finished");
  });
});

describe("activity through the day", () => {
  it("counts the trips running at the start of each minute", () => {
    const minutes = activity(timetable, calendar, 1);
    expect(minutes).toHaveLength(ACTIVITY_MINUTES);
    const changes = Array.from(minutes.entries()).filter(
      ([minute, count]) => count !== (minutes[minute - 1] ?? 0),
    );
    // Until 00:15 the trip of the evening before runs. A trip ends at its last arrival.
    expect(changes).toEqual([
      [0, 1],
      [15, 0],
      [480, 1],
      [500, 0],
      [600, 1],
      [620, 0],
    ]);
  });
});
