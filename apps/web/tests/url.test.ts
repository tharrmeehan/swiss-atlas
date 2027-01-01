import { describe, expect, it } from "vitest";
import { defaultPopulation, defaultRoads } from "../src/app/state";
import { formatHash, parseHash } from "../src/app/url";
import { defaultVisibility } from "../src/features/layers/registry";

describe("shareable links", () => {
  it("survives a round trip", () => {
    const state = {
      camera: { zoom: 9.25, center: [7.4474, 46.948] as [number, number], bearing: -30, pitch: 45 },
      selectedId: "municipality:351",
      visible: { ...defaultVisibility, density: true, rail: false },
    };
    expect(parseHash(formatHash(state))).toEqual(state);
  });

  it("restores a trip and a moment", () => {
    const trip = { edition: "20261219", mode: "rail" as const, trip: 4711, day: 31 };
    const hash = formatHash({ trip, time: "2027-01-13T07:42" });
    expect(hash).toBe("#sel=trip:20261219/rail/4711/31&t=2027-01-13T07:42");
    expect(parseHash(hash)).toEqual({ trip, time: "2027-01-13T07:42" });
  });

  it("restores the population view and a fictional resident", () => {
    const population = {
      open: true,
      measure: "change" as const,
      flows: "work" as const,
      vehicles: true,
      walkers: false,
    };
    const person = { build: "fd4f8384", person: 817 };
    const hash = formatHash({ person, population });
    expect(hash).toBe("#sel=person:fd4f8384/817&population=change,work,vehicles,nowalkers");
    expect(parseHash(hash)).toEqual({ person, population });
    expect(formatHash({ population: { ...defaultPopulation, open: true } })).toBe(
      "#population=present",
    );
    expect(formatHash({ population: defaultPopulation })).toBe("");
    expect(parseHash("#population=present,home").population?.flows).toBe("all");
  });

  it("restores simulated cars, one of them and one direction of a road", () => {
    const roads = { ...defaultRoads, open: true };
    expect(formatHash({ roads })).toBe("#roads=jams");
    const changed = { ...roads, run: "free" as const, measure: "wait" as const, vehicles: true };
    const car = { build: "63dd95a4", driver: 1231 };
    const hash = formatHash({ car, roads: changed });
    expect(hash).toBe("#sel=car:63dd95a4/1231&roads=free,wait,vehicles");
    expect(parseHash(hash)).toEqual({ car, roads: changed });
    const road = { build: "63dd95a4", edge: 37891 };
    expect(parseHash(formatHash({ road, roads }))).toEqual({ road, roads });
    expect(formatHash({ roads: defaultRoads })).toBe("");
    // Among the population, only a run that moves residents is worth a word.
    const population = { ...defaultPopulation, open: true };
    expect(formatHash({ population, roads: defaultRoads })).toBe("#population=present");
    expect(formatHash({ population, roads: { ...defaultRoads, run: "free" } })).toBe(
      "#population=present&roads=free",
    );
  });

  it.each([
    "#roads=jam",
    "#roads=limited",
    "#sel=car:63dd95a4",
    "#population=everyone",
    "#sel=person:x",
    "#sel=person:fd4f8384/-1",
  ])("ignores the broken link %s", (hash) => {
    expect(parseHash(hash)).toEqual({});
  });

  it.each(["#sel=trip:20261219/hyperloop/1/2", "#sel=trip:x", "#t=yesterday", "#t=2027-01-13"])(
    "ignores the broken link %s",
    (hash) => {
      expect(parseHash(hash)).toEqual({});
    },
  );

  it("stays short when layers are at their defaults", () => {
    expect(formatHash({ selectedId: "canton:2", visible: defaultVisibility })).toBe(
      "#sel=canton:2",
    );
    expect(formatHash({ visible: defaultVisibility })).toBe("");
  });

  it("remembers what colours mean, unless it is the default", () => {
    expect(formatHash({ colorBy: "category" })).toBe("#color=category");
    expect(parseHash("#color=category").colorBy).toBe("category");
    expect(formatHash({ colorBy: "line" })).toBe("");
    expect(parseHash("#color=rainbow").colorBy).toBeUndefined();
  });

  it("remembers buildings with their quality, and knows older links without them", () => {
    const visible = { ...defaultVisibility, buildings: true };
    const hash = formatHash({ visible, quality: "high" });
    expect(hash).toMatch(/buildings&quality=high$/);
    expect(parseHash(hash)).toEqual({ visible, quality: "high" });
    expect(formatHash({ visible, quality: "balanced" })).not.toContain("quality");
    expect(parseHash("#quality=ultra").quality).toBeUndefined();
    expect(parseHash("#layers=rail,stations").visible?.buildings).toBe(false);
  });

  it("can describe a map without any layer", () => {
    const none = parseHash("#layers=").visible;
    expect(Object.values(none ?? {}).some(Boolean)).toBe(false);
  });

  it.each(["#map=abc", "#map=99/47/8", "#map=8/200/8", "#map=8/47", "#map="])(
    "ignores the broken camera %s",
    (hash) => {
      expect(parseHash(hash).camera).toBeUndefined();
    },
  );

  it("ignores unknown layers and keys", () => {
    const { visible } = parseHash("#layers=rail,teleporters&evil=1");
    expect(visible?.rail).toBe(true);
    expect(visible?.cantons).toBe(false);
  });
});
