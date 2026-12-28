import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import { describe, expect, it } from "vitest";
import {
  defaultOpacities,
  defaultVisibility,
  LAYER_IDS,
  type LayerId,
} from "../src/features/layers/registry";
import { toSelection } from "../src/features/map/pick";
import { buildStyle, PICK_ORDER, type MapStyleState } from "../src/features/map/style";
import { catalog } from "./published";

const base: MapStyleState = {
  theme: "light",
  visible: defaultVisibility,
  opacity: defaultOpacities,
  selectedId: null,
  fallback: false,
  journey: null,
};
const everything = Object.fromEntries(LAYER_IDS.map((id) => [id, true])) as Record<
  LayerId,
  boolean
>;

describe("map style", () => {
  it.each<[string, Partial<MapStyleState>]>([
    ["the default map", {}],
    ["every layer in the dark theme", { theme: "dark", visible: everything }],
    ["a selected motorway", { selectedId: "road:A1" }],
    ["the fallback map", { fallback: true }],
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

  it("can hit-test every interactive layer", () => {
    const ids = buildStyle(base).layers.map((layer) => layer.id);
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

  it("ignores features that have nothing to show", () => {
    expect(toSelection("road", { refs: "" })).toBeNull();
    expect(toSelection("lake", { id: "waterbody:1" })).toBeNull();
    expect(toSelection("rail", { ...rail, tracks: "two" })).toBeNull();
  });
});
