import { describe, expect, it } from "vitest";
import { ServiceCalendar } from "../../src/features/mobility/engine/time";
import { parseRecords } from "../../src/features/population/data/records";
import { modelDay, nearestModelDay } from "../../src/features/population/engine/day";
import { FlowIndex } from "../../src/features/population/engine/flows";
import {
  describeSampled,
  episodeAt,
  mainDestination,
  numberOf,
  sampledRow,
} from "../../src/features/population/engine/person";
import {
  DAY_MINUTES,
  PresenceEvaluator,
  STATES,
  sumOver,
  TRAVELLING,
} from "../../src/features/population/engine/presence";
import { examples } from "../../src/features/population/engine/sample";
import {
  classOf,
  CHANGE_BREAKS,
  measureValues,
  residentWeights,
} from "../../src/features/population/measures";
import { flowFeatures, largestFlows } from "../../src/features/population/rendering/flows";
import {
  BUILD,
  EDUCATION,
  encodeSample,
  ERRAND,
  HOME,
  NOWHERE,
  reference,
  sample,
  UNNAMED_ZURICH,
  WORK,
  type SampleHousehold,
  type SampleTrip,
} from "./sample";

const [ZURICH, WINTERTHUR, BERN] = [0, 1, 2];
const households: SampleHousehold[] = [
  {
    zone: WINTERTHUR,
    weight: 50_000,
    people: [
      {
        role: 4,
        trips: [
          [450, 30, ZURICH, WORK, WORK],
          [1050, 25, WINTERTHUR, ERRAND, ERRAND],
          [1100, 5, WINTERTHUR, HOME, WORK],
        ],
      },
      {
        age: 0,
        role: 1,
        trips: [
          [450, 10, WINTERTHUR, EDUCATION, EDUCATION],
          [700, 10, WINTERTHUR, HOME, EDUCATION],
        ],
      },
    ],
  },
  { zone: ZURICH, weight: 40_001, people: [{}] },
  {
    zone: BERN,
    weight: 60_000,
    people: [
      {
        role: 4,
        trips: [
          [400, 60, UNNAMED_ZURICH, WORK, WORK],
          [1000, 60, BERN, HOME, WORK],
        ],
      },
    ],
  },
];
const records = sample(households);
const total = 50_000 * 2 + 40_001 + 60_000;
const sum = (values: Iterable<number>) => [...values].reduce((a, b) => a + b, 0);

/** A population with days of every shape, the same on every run. */
function mixed(): SampleHousehold[] {
  let state = 12345;
  const random = (limit: number) => {
    state = (state * 1103515245 + 12345) % 2 ** 31;
    return Math.floor((state / 2 ** 31) * limit);
  };
  return Array.from({ length: 150 }, () => ({
    zone: random(3),
    weight: 1 + random(90_000),
    people: Array.from({ length: 1 + random(5) }, () => {
      const trips: SampleTrip[] = [];
      let clock = random(300);
      while (clock < 1300 && trips.length < 8) {
        const minutes = 1 + random(90);
        trips.push([clock, minutes, random(NOWHERE + 1), random(5), 1 + random(4)]);
        // Some leave in the very minute they arrive.
        clock += minutes + random(3) * random(200);
      }
      return { trips };
    }),
  }));
}

describe("population file", () => {
  it("gives every person a home and every trip an origin", () => {
    expect(records.buildId).toBe(BUILD);
    expect([...records.person.home]).toEqual([ZURICH, WINTERTHUR, WINTERTHUR, BERN]);
    expect([...records.trip.origin].slice(0, 3)).toEqual([WINTERTHUR, ZURICH, WINTERTHUR]);
    expect(records.zones).toBe(6);
  });

  it("rejects overlapping trips and trips that cross midnight", () => {
    const invalid = (start: number) =>
      sample([
        {
          zone: 0,
          weight: 1000,
          people: [
            {
              trips: [
                [500, 15, 1, WORK, WORK],
                [start, 10, 0, HOME, WORK],
              ],
            },
          ],
        },
      ]);
    expect(() => invalid(514)).toThrow(/invalid trip/);
    expect(() => invalid(1430)).toThrow(/outside the modelled day/);
  });

  it("refuses tables that do not fit together", () => {
    const whole = new Uint8Array(encodeSample(households));
    const text = new TextDecoder("latin1").decode(whole);
    // One household record fewer in the header than there are households in the table.
    const broken = text.replace(
      '"name":"personTrips","type":"uint8","length":4',
      '"name":"personTrips","type":"uint8","length":3',
    );
    const bytes = Uint8Array.from(broken, (char) => char.charCodeAt(0));
    expect(() => parseRecords(bytes.buffer)).toThrow(/do not fit together/);
  });
});

describe("presence", () => {
  const evaluator = new PresenceEvaluator(records);
  const statesOf = (zone: number, minute: number) =>
    sumOver(evaluator.at(minute).residents, [zone], STATES);

  it("leaves in the minute of the departure and is there in the minute of the arrival", () => {
    expect(statesOf(BERN, 399)[HOME]).toBe(60_000);
    expect(statesOf(BERN, 400)[TRAVELLING]).toBe(60_000);
    expect(statesOf(BERN, 459)[TRAVELLING]).toBe(60_000);
    expect(statesOf(BERN, 460)[WORK]).toBe(60_000);
  });

  it("counts nobody at a place while on the way", () => {
    const { there } = evaluator.at(451);
    expect(sum(there)).toBe(total - 50_000 * 2 - 60_000);
    expect(there[ZURICH * TRAVELLING + WORK]).toBe(0);
  });

  it("keeps people in an unnamed commune apart from every named one", () => {
    const { there } = evaluator.at(600);
    expect(there[UNNAMED_ZURICH * TRAVELLING + WORK]).toBe(60_000);
    expect(sum(sumOver(there, [ZURICH, WINTERTHUR, BERN], TRAVELLING))).toBe(total - 60_000);
  });

  it("agrees with a simple walk through every day, and loses nobody", () => {
    const people = sample(mixed());
    const engine = new PresenceEvaluator(people);
    const everybody = sum(people.person.weight);
    const course = engine.course();
    for (let minute = 0; minute < DAY_MINUTES; minute += 7) {
      const expected = reference(people, minute);
      const found = engine.at(minute);
      expect(found.there).toEqual(expected.there);
      expect(found.residents).toEqual(expected.residents);
      expect(sum(found.residents)).toBe(everybody);
      expect(sum(course.subarray(minute * STATES, (minute + 1) * STATES))).toBe(everybody);
    }
  });

  it("gives the same answer whatever was asked before, also into a used object", () => {
    const people = sample(mixed());
    const engine = new PresenceEvaluator(people);
    const used = engine.at(0);
    for (const minute of [1439, 463, 464, 30, 29, 900, 463]) {
      engine.at(minute, used);
      const fresh = new PresenceEvaluator(people).at(minute);
      expect(used).toEqual(fresh);
    }
  });
});

describe("trips between communes", () => {
  const index = new FlowIndex(records);
  const query = { start: 420, end: 480, purpose: null };

  it("adds up trips by the minute they start, within communes too", () => {
    expect(index.between(query)).toEqual([
      { from: WINTERTHUR, to: ZURICH, weight: 50_000, records: 1 },
      { from: WINTERTHUR, to: WINTERTHUR, weight: 50_000, records: 1 },
    ]);
    // The end is exclusive: the trip at 450 belongs to one of two neighbouring windows.
    expect(index.between({ ...query, end: 450 })).toEqual([]);
    expect(index.between({ ...query, start: 450, end: 451 })).toHaveLength(2);
  });

  it("filters by purpose and place without counting a trip twice", () => {
    expect(index.between({ ...query, purpose: EDUCATION })).toHaveLength(1);
    const day = { start: 0, end: DAY_MINUTES, purpose: null };
    const all = index.between(day);
    expect(sum(all.map((flow) => flow.records))).toBe(records.trip.count);
    const both = index.between({ ...day, touching: new Set([ZURICH, WINTERTHUR]) });
    expect(sum(both.map((flow) => flow.records))).toBe(5);
  });

  it("draws only what has a place, and keeps both directions apart", () => {
    const flows = index.between({ start: 0, end: DAY_MINUTES, purpose: null });
    const drawn = flowFeatures(records, largestFlows(records, flows, 10, 10));
    // Bern to the unnamed commune and back is counted, but cannot be drawn.
    const lines = drawn.features.filter(({ geometry }) => geometry.type === "LineString");
    expect(lines).toHaveLength(2);
    const middles = lines.map(({ geometry }) =>
      geometry.type === "LineString" ? geometry.coordinates[10] : null,
    );
    expect(middles[0]).not.toEqual(middles[1]);
    expect(largestFlows(records, flows, 1, 0)).toHaveLength(1);
  });
});

describe("a fictional resident", () => {
  it("has a day without gaps", () => {
    const person = describeSampled(records, 1)!;
    expect(person.episodes[0]?.start).toBe(0);
    expect(person.episodes.at(-1)?.end).toBe(DAY_MINUTES);
    person.episodes.slice(1).forEach((episode, index) => {
      expect(episode.start).toBe(person.episodes[index]?.end);
    });
    expect(person.household).toEqual([1, 2]);
    expect(mainDestination(person)).toBe(ZURICH);
    expect(episodeAt(person, 450)).toMatchObject({ kind: "trip", from: WINTERTHUR, to: ZURICH });
    expect(episodeAt(person, 480)).toMatchObject({ kind: "stay", activity: WORK, zone: ZURICH });
  });

  it("retains a primary workplace on a day off", () => {
    const people = sample([{ zone: 0, weight: 5000, people: [{ work: 2, role: 4 }] }]);
    const resident = describeSampled(people, 0)!;
    expect(mainDestination(resident)).toBe(2);
    expect(episodeAt(resident, 500)).toMatchObject({ kind: "stay", activity: HOME });
  });

  it("can stay at home, and does not exist beyond the records", () => {
    expect(describeSampled(records, 0)?.episodes).toEqual([
      { kind: "stay", start: 0, end: DAY_MINUTES, activity: HOME, zone: ZURICH },
    ]);
    for (const number of [-1, 4, 1.5, NaN]) expect(describeSampled(records, number)).toBeNull();
  });

  it("is the same person in the sample and in the whole population", () => {
    const some = sample([
      { zone: 0, weight: 5000, people: [{}, {}], number: 40 },
      { zone: 1, weight: 5000, people: [{ age: 5 }], number: 900 },
    ]);
    expect([0, 1, 2].map((row) => numberOf(some, row))).toEqual([40, 41, 900]);
    for (const row of [0, 1, 2]) expect(sampledRow(some, numberOf(some, row))).toBe(row);
    for (const number of [0, 39, 42, 899, 901]) expect(sampledRow(some, number)).toBeNull();
    expect(describeSampled(some, 1)).toMatchObject({ person: 41, sampled: 1, household: [40, 41] });
  });

  it("is found again on the same page of examples", () => {
    const people = sample(mixed());
    const page = examples(people, [0, 2], 3, 4);
    expect(examples(people, [0, 2], 3, 4)).toEqual(page);
    expect(page).toHaveLength(4);
    for (const person of page) expect([0, 2]).toContain(people.person.home[person]);
    expect(examples(records, [ZURICH], 5, 4)).toEqual([0]);
  });
});

describe("the modelled day", () => {
  const calendar = new ServiceCalendar("Europe/Berlin", "2026-12-13", "2027-12-11");
  const excluded = new Set(["2027-03-26", "2027-03-29"]);
  const at = (date: string, hour: number, minute: number) =>
    calendar.at(calendar.dayIndex(date)!, hour, minute);

  it("follows the wall clock on weekdays only", () => {
    expect(modelDay(calendar, at("2027-01-13", 7, 42), excluded)).toEqual({
      modelled: true,
      minute: 462,
    });
    expect(modelDay(calendar, at("2027-07-14", 7, 42) + 59_999, excluded)).toMatchObject({
      minute: 462,
    });
    expect(modelDay(calendar, at("2027-01-16", 7, 42), excluded)).toMatchObject({
      reason: "weekend",
    });
    expect(modelDay(calendar, at("2027-03-26", 7, 42), excluded)).toMatchObject({
      reason: "holiday",
    });
  });

  it("changes at midnight, in both directions", () => {
    const friday = at("2027-01-15", 23, 59);
    expect(modelDay(calendar, friday, excluded)).toMatchObject({ minute: 1439 });
    expect(modelDay(calendar, friday + 60_000, excluded)).toMatchObject({ modelled: false });
    const monday = at("2027-01-18", 0, 0);
    expect(modelDay(calendar, monday, excluded)).toMatchObject({ minute: 0 });
    expect(modelDay(calendar, monday - 1, excluded)).toMatchObject({ modelled: false });
  });

  it("never meets a change of the clocks, which fall on Sundays", () => {
    for (const date of ["2027-03-28", "2027-10-31"]) {
      const day = calendar.dayIndex(date)!;
      expect(calendar.midnight(day + 1) - calendar.midnight(day)).not.toBe(24 * 3_600_000);
      expect(modelDay(calendar, calendar.midnight(day), excluded)).toMatchObject({
        reason: "weekend",
      });
    }
  });

  it("finds the next covered day, or the last one at the end of the timetable", () => {
    const next = (date: string) =>
      calendar.date(nearestModelDay(calendar, calendar.dayIndex(date)!, excluded)!);
    // Good Friday, a weekend and Easter Monday in a row.
    expect(next("2027-03-26")).toBe("2027-03-30");
    expect(next("2027-01-13")).toBe("2027-01-13");
    expect(next("2027-12-11")).toBe("2027-12-10");
  });
});

describe("measures", () => {
  const residents = residentWeights(records);
  const land = Float64Array.from([10, 5, NaN]);
  const now = new PresenceEvaluator(records).at(600);

  it("relates people to land or to residents", () => {
    expect([...measureValues("present", now, residents, land)]).toEqual([
      expect.closeTo(9.0001),
      10,
      NaN,
    ]);
    const change = measureValues("change", now, residents, land);
    expect(change[WINTERTHUR]).toBe(-50);
    expect(change[BERN]).toBe(-100);
    expect(change[ZURICH]).toBeGreaterThan(100);
    expect(measureValues("work", now, residents, land)[ZURICH]).toBe(5);
    expect(measureValues("out", now, residents, land)[ZURICH]).toBe(0);
  });

  it("puts a value on a break into the higher class, and marks missing ones", () => {
    expect([-60, -50, 0, 10, 250, NaN].map((value) => classOf(value, CHANGE_BREAKS))).toEqual([
      0, 1, 3, 4, 6, -1,
    ]);
  });
});
