import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { readContainer, unpack } from "../../src/features/mobility/data/container";
import { parseTimetable } from "../../src/features/mobility/data/timetable";
import { encode, encodeFeed, LINE, STOPS } from "./feed";

const anything = z.object({});

describe("timetable file", () => {
  it("is unpacked in the browser, because hosts do not know the type", async () => {
    const packed = gzipSync(new Uint8Array([1, 2, 3]));
    const buffer = await unpack(new Response(packed));
    expect([...new Uint8Array(buffer)]).toEqual([1, 2, 3]);
  });

  it("refuses an empty, cut or foreign file", () => {
    const whole = encode({}, [["a", "int32", [1, 2, 3]]]);
    expect(() => readContainer(new ArrayBuffer(0), anything)).toThrow(/damaged/);
    expect(() => readContainer(whole.slice(0, 20), anything)).toThrow(/damaged/);
    const cut = readContainer(whole.slice(0, whole.byteLength - 8), anything);
    expect(() => cut.column("a")).toThrow(/ends inside/);
    expect(() => readContainer(whole, anything).column("b")).toThrow(/no column b/);
  });

  it("refuses another version of the contract", () => {
    const old = encode({ schemaVersion: "9.9", mode: "rail" }, []);
    expect(() => parseTimetable(old, 14)).toThrow(/schemaVersion/);
  });

  it("reads trips, days and shapes", () => {
    const buffer = encodeFeed({
      dayCount: 14,
      stops: STOPS,
      patterns: [LINE],
      trips: [
        {
          pattern: 0,
          start: 480,
          days: [0, 9, 13],
          times: [
            [0, 0],
            [5, 5],
            [9, 9],
          ],
        },
      ],
    });
    const timetable = parseTimetable(buffer, 14);
    const runs = Array.from({ length: 16 }, (_, day) => day - 1).filter((day) =>
      timetable.runsOn(0, day),
    );
    expect(runs).toEqual([0, 9, 13]);
    expect(timetable.stops.name(1)).toBe("Beheim");
    expect(timetable.legs.count).toBe(2);
  });
});
