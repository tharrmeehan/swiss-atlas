import { describe, expect, it } from "vitest";
import { ServiceCalendar } from "../../src/features/mobility/engine/time";

const year = new ServiceCalendar("Europe/Berlin", "2026-12-13", "2027-12-11");
const iso = (instant: number) => new Date(instant).toISOString().slice(0, 16);
const HOUR = 3_600_000;

describe("service calendar", () => {
  it("knows its first and last day and nothing beyond", () => {
    expect(year.dayCount).toBe(364);
    expect(year.dayIndex("2026-12-13")).toBe(0);
    expect(year.dayIndex("2027-12-11")).toBe(363);
    expect(year.dayIndex("2026-12-12")).toBeNull();
    expect(year.dayIndex("2027-12-12")).toBeNull();
    expect(year.dayIndex("not a date")).toBeNull();
    expect(year.date(31)).toBe("2027-01-13");
  });

  // The pipeline tests the same instants, so the two implementations cannot drift apart.
  it.each([
    ["2027-01-13", "2027-01-12T23:00"],
    ["2027-07-14", "2027-07-13T22:00"],
    ["2027-03-28", "2027-03-27T22:00"],
    ["2027-10-31", "2027-10-30T23:00"],
  ])("counts service time on %s from noon minus 12 hours", (date, origin) => {
    expect(iso(year.origin(year.dayIndex(date)!))).toBe(origin);
  });

  it("gives days with a clock change 23 and 25 hours", () => {
    const length = (date: string) => {
      const day = year.dayIndex(date)!;
      return (year.midnight(day + 1) - year.midnight(day)) / HOUR;
    };
    expect(length("2027-01-13")).toBe(24);
    expect(length("2027-03-28")).toBe(23);
    expect(length("2027-10-31")).toBe(25);
  });

  it("shows published times unchanged after a clock change", () => {
    for (const date of ["2027-03-28", "2027-10-31"]) {
      const instant = year.origin(year.dayIndex(date)!) + 7.5 * HOUR;
      expect(year.local(instant)).toMatchObject({ date, hour: 7, minute: 30 });
    }
  });

  it("finds the instant of a wall clock time", () => {
    const at = (date: string, hour: number, minute = 0) =>
      iso(year.at(year.dayIndex(date)!, hour, minute));
    expect(at("2027-01-13", 7, 42)).toBe("2027-01-13T06:42");
    expect(at("2027-07-14", 7, 42)).toBe("2027-07-14T05:42");
    // 02:30 does not exist in March and comes twice in October.
    expect(at("2027-03-28", 2, 30)).toBe("2027-03-28T01:30");
    expect(at("2027-10-31", 2, 30)).toBe("2027-10-31T00:30");
    expect(at("2027-10-31", 3)).toBe("2027-10-31T02:00");
  });

  it("writes moments for links so that they can be read back", () => {
    const back = (text: string) => year.format(year.parse(text) ?? NaN);
    expect(back("2027-01-13T07:42")).toBe("2027-01-13T07:42");
    // The second 02:30 of the night on which clocks go back.
    const second = Date.parse("2027-10-31T01:30:00Z");
    expect(year.format(second)).toBe("2027-10-31T01:30Z");
    expect(year.parse("2027-10-31T01:30Z")).toBe(second);
    expect(year.format(second - HOUR)).toBe("2027-10-31T02:30");
    for (const text of ["2028-01-13T07:42", "2026-12-12T07:42", "2027-01-13T25:00", "noon"]) {
      expect(year.parse(text)).toBeNull();
    }
  });

  it("assigns instants to local days, also outside the validity", () => {
    expect(year.dayAt(Date.parse("2027-01-12T22:59:59Z"))).toBe(30);
    expect(year.dayAt(Date.parse("2027-01-12T23:00:00Z"))).toBe(31);
    expect(year.dayAt(Date.parse("2026-12-12T12:00:00Z"))).toBe(-1);
    expect(year.dayAt(Date.parse("2028-01-01T12:00:00Z"))).toBeGreaterThan(363);
  });
});
