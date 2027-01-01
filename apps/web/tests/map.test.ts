import type { FeatureCollection } from "geojson";
import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import { describe, expect, it } from "vitest";
import {
  defaultOpacities,
  defaultVisibility,
  LAYER_IDS,
  type LayerId,
} from "../src/features/layers/registry";
import { toSelection } from "../src/features/map/pick";
import { palettes } from "../src/features/map/palette";
import {
  ABOVE_BUILDINGS,
  buildStyle,
  PICK_ORDER,
  type MapStyleState,
} from "../src/features/map/style";
import { catalog } from "./published";

const base: MapStyleState = {
  theme: "light",
  visible: defaultVisibility,
  opacity: defaultOpacities,
  selectedId: null,
  fallback: false,
  journey: null,
  journeyColor: null,
  population: null,
  flows: null,
  roads: null,
  impact: null,
};
const flows: FeatureCollection = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: { trips: 1, width: 1, kind: "between" },
      geometry: {
        type: "LineString",
        coordinates: [
          [7, 47],
          [8, 47],
        ],
      },
    },
  ],
};
const everything = Object.fromEntries(LAYER_IDS.map((id) => [id, true])) as Record<
  LayerId,
  boolean
>;

describe("roads of simulated cars", () => {
  const roads = {
    measure: "use" as const,
    known: true,
    area: ["canton:19"],
    selectedEdge: null,
  };
  const layer = (state: Partial<MapStyleState>, id: string) =>
    buildStyle({ ...base, ...state }).layers.find((candidate) => candidate.id === id);

  it("are only asked for while they are shown", () => {
    expect(Object.keys(buildStyle(base).sources)).not.toContain("roads");
    expect(Object.keys(buildStyle({ ...base, roads }).sources)).toContain("roads");
    // Roads can be asked about while their use is not coloured.
    expect(layer({ roads: { ...roads, measure: null } }, "car-road-forward")).toBeDefined();
  });

  it("look different when nobody came by and when nothing is known", () => {
    expect(layer({ roads }, "car-road")?.paint).not.toHaveProperty("line-dasharray");
    expect(layer({ roads: { ...roads, known: false } }, "car-road")?.paint).toHaveProperty(
      "line-dasharray",
    );
  });

  it("use no red, not for the busiest road either, and fade the railways", () => {
    for (const theme of ["light", "dark"] as const) {
      for (const color of palettes[theme].carUse) {
        const [red, , blue] = [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16));
        expect(blue).toBeGreaterThan(red ?? 255);
      }
    }
    expect(layer({ roads }, "rail")?.paint).toMatchObject({ "line-opacity": 0.25 });
  });

  it("tell the directions apart when clicked", () => {
    expect(toSelection("car-road-forward", {}, 7)).toEqual({ kind: "car_road", edge: 14 });
    expect(toSelection("car-road-backward", {}, 7)).toEqual({ kind: "car_road", edge: 15 });
    expect(toSelection("car-road-forward", {}, undefined)).toBeNull();
  });

  it("select a segment by its number and mark what lies behind a car", () => {
    expect(
      layer({ roads: { ...roads, selectedEdge: 15 } }, "selected-car-road-line"),
    ).toMatchObject({ filter: ["==", ["id"], 7] });
    const journey: FeatureCollection = { type: "FeatureCollection", features: [] };
    expect(layer({ journey }, "journey-done")?.paint).toHaveProperty("line-dasharray");
  });
});

describe("the way of a selected journey", () => {
  const journey: FeatureCollection = { type: "FeatureCollection", features: [] };
  const paints = (journeyColor: string | null) =>
    buildStyle({ ...base, journey, journeyColor }).layers.flatMap((layer) =>
      layer.id.startsWith("journey-") && layer.type === "line" ? [layer.paint?.["line-color"]] : [],
    );

  it("has the colour of its line on top of the yellow of the selection", () => {
    const colors = paints("#009fe3");
    expect(colors.at(-1)).toBe("#009fe3");
    expect(colors).toContain("#ffd500");
  });

  it("is yellow for a walk", () => {
    expect(paints(null).at(-1)).toBe("#ffd500");
  });
});

const impact: FeatureCollection = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: {
        id: "station:1",
        name: "A",
        tone: "change-6",
        label: "−3",
        kind: "origin",
        mark: false,
        selected: true,
      },
      geometry: { type: "Point", coordinates: [8, 47] },
    },
  ],
};

describe("map style", () => {
  it.each<[string, Partial<MapStyleState>]>([
    ["the default map", {}],
    ["every layer in the dark theme", { theme: "dark", visible: everything }],
    ["a selected motorway", { selectedId: "road:A1" }],
    ["a selected street", { selectedId: "street:4711" }],
    ["the fallback map", { fallback: true }],
    ["the regional impact", { impact, theme: "dark" }],
    ["the population with trips", { population: { measure: "present" }, flows }],
    ["a selected journey", { journey: flows, journeyColor: "#009fe3" }],
    ["the comparison in the dark theme", { theme: "dark", population: { measure: "change" } }],
    [
      "simulated cars",
      { roads: { measure: "wait", known: false, area: ["canton:19"], selectedEdge: 15 } },
    ],
  ])("is valid for %s", (_name, change) => {
    const style = buildStyle({ ...base, ...change });
    expect(validateStyleMin(style)).toEqual([]);
    const ids = style.layers.map((layer) => layer.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("only draws layers that exist in the published tiles", () => {
    const published = new Set(catalog.layers.map((layer) => `${layer.tileset}/${layer.id}`));
    for (const layer of buildStyle({ ...base, visible: everything }).layers) {
      if ("source-layer" in layer) {
        expect(published).toContain(`${layer.source}/${layer["source-layer"]}`);
      }
    }
  });

  it("keeps what was chosen above buildings, and the ground below them", () => {
    const roads = { measure: "use" as const, known: true, area: [], selectedEdge: 15 };
    const ids = buildStyle({ ...base, roads, journey: flows, selectedId: "street:1" }).layers.map(
      (layer) => layer.id,
    );
    const buildings = ids.indexOf(ABOVE_BUILDINGS);
    expect(buildings).toBeGreaterThan(0);
    for (const id of [
      "selected-car-road-line",
      "selected-street-line",
      "journey-line",
      "station",
    ]) {
      expect(ids.indexOf(id)).toBeGreaterThan(buildings);
    }
    for (const id of ["street", "rail", "lake", "car-road-forward"]) {
      expect(ids.indexOf(id)).toBeLessThan(buildings);
    }
  });

  it("keeps the selection highlighted while layers are toggled", () => {
    const highlight = (visible: Record<LayerId, boolean>) =>
      buildStyle({ ...base, selectedId: "canton:2", visible }).layers.filter((layer) =>
        layer.id.startsWith("selected-"),
      );
    expect(highlight({ ...defaultVisibility, cantons: false })).toEqual(
      highlight(defaultVisibility),
    );
  });

  it("contacts no third party unless relief is switched on", () => {
    const hosts = (state: MapStyleState) =>
      JSON.stringify(buildStyle(state)).match(/https?:\/\/[^/"]+/g) ?? [];
    expect(new Set(hosts(base))).toEqual(new Set([new URL(document.baseURI).origin]));
    expect(hosts({ ...base, visible: everything })).toContain("https://wmts.geo.admin.ch");
  });

  it("never draws generalised roads and detailed streets at the same zoom", () => {
    const layers = buildStyle({ ...base, visible: everything }).layers;
    const highest = layers.flatMap((layer) =>
      "source-layer" in layer && layer["source-layer"] === "road" ? [layer.maxzoom ?? 24] : [],
    );
    const lowest = layers.flatMap((layer) =>
      "source-layer" in layer && layer["source-layer"] === "street" ? [layer.minzoom ?? 0] : [],
    );
    expect(Math.max(...highest)).toBe(Math.min(...lowest));
  });

  it("can hit-test every interactive layer", () => {
    const roads = { measure: "use" as const, known: true, area: [], selectedEdge: null };
    const ids = buildStyle({ ...base, roads, impact }).layers.map((layer) => layer.id);
    expect(ids).toEqual(expect.arrayContaining([...PICK_ORDER]));
  });
});

describe("clicking a map feature", () => {
  const rail = {
    id: "rail:x",
    from_name: "Bern",
    to_name: "Thun",
    operator_code: "SBB",
    gauge: "1435 mm",
    electrification: "AC 16.7 Hz",
    tracks: 2,
    length_km: 3.1,
    network: "rail",
  };

  it("selects entities, numbered roads and rail sections", () => {
    expect(toSelection("canton-area", { id: "canton:2" })).toEqual({
      kind: "entity",
      id: "canton:2",
    });
    expect(toSelection("road", { ref: "A1", refs: ";A1;A3;" })).toEqual({
      kind: "entity",
      id: "road:A1",
    });
    expect(toSelection("rail", rail)?.kind).toBe("rail_segment");
  });

  it("selects a street by its number and a numbered one as the whole road", () => {
    const street = { kind: "narrow", name: "Weite Gasse", surface: "hard" };
    expect(toSelection("street", street, 4711)).toEqual({
      kind: "street",
      street: { id: 4711, ...street },
    });
    expect(toSelection("street", { ...street, ref: "H3" }, 4711)).toEqual({
      kind: "entity",
      id: "road:H3",
    });
    expect(toSelection("path", { kind: "path" }, 1)?.kind).toBe("street");
    expect(toSelection("path", { kind: "hyperloop" }, 1)).toBeNull();
  });

  it("ignores features that have nothing to show", () => {
    expect(toSelection("road", { refs: "" })).toBeNull();
    expect(toSelection("lake", { id: "waterbody:1" })).toBeNull();
    expect(toSelection("rail", { ...rail, tracks: "two" })).toBeNull();
  });
});
