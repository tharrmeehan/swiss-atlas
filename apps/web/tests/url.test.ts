import { describe, expect, it } from "vitest";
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
