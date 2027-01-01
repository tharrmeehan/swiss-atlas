import { describe, expect, it } from "vitest";
import {
  defaultPopulation,
  defaultRoads,
  defaultScenarios,
  reducer,
  shownLayers,
  type AppState,
} from "../src/app/state";
import { defaultOpacities, defaultVisibility } from "../src/features/layers/registry";

const state: AppState = {
  theme: "light",
  visible: defaultVisibility,
  opacity: defaultOpacities,
  colorBy: "line",
  quality: "balanced",
  selection: { kind: "entity", id: "canton:2" },
  population: defaultPopulation,
  roads: defaultRoads,
  scenarios: defaultScenarios,
  mapStatus: "ready",
  failed: [],
};

describe("app state", () => {
  it("keeps the selection when its layer is hidden and layers are reset", () => {
    const hidden = reducer(state, { type: "toggle-layer", id: "cantons" });
    expect(hidden.visible.cantons).toBe(false);
    const reset = reducer(hidden, { type: "reset-layers" });
    expect(reset.visible).toEqual(defaultVisibility);
    expect(reset.selection).toEqual(state.selection);
  });

  it("changes what colours mean until the layers are reset", () => {
    const chosen = reducer(state, { type: "color-by", mode: "operator" });
    expect(chosen).toEqual({ ...state, colorBy: "operator" });
    expect(reducer(chosen, { type: "reset-layers" }).colorBy).toBe("line");
  });

  it("records a failing source once, however many tiles fail", () => {
    const once = reducer(state, { type: "source-failed", tileset: "mobility" });
    expect(reducer(once, { type: "source-failed", tileset: "mobility" })).toBe(once);
    expect(reducer(once, { type: "retry-sources" }).failed).toEqual([]);
  });

  it("gives relief a fresh attempt when it is switched on again", () => {
    const failed = reducer(state, { type: "source-failed", tileset: "relief" });
    expect(reducer(failed, { type: "toggle-layer", id: "relief" }).failed).toEqual([]);
  });

  it("shows one of population and roads at a time, with switches of their own", () => {
    const people = reducer(state, { type: "population", change: { open: true, vehicles: true } });
    const roads = reducer(people, { type: "roads", change: { open: true } });
    expect([roads.population.open, roads.roads.open]).toEqual([false, true]);
    // Scheduled vehicles were asked for among people, not among cars.
    expect(shownLayers(roads).trains).toBe(false);
    expect(shownLayers(roads).roads).toBe(true);
    const back = reducer(roads, { type: "population", change: { open: true } });
    expect([back.population.open, back.roads.open]).toEqual([true, false]);
    expect(shownLayers(back).trains).toBe(true);
  });

  it("keeps buildings over the population and the cars, and resets them with the layers", () => {
    const on = reducer(reducer(state, { type: "toggle-layer", id: "buildings" }), {
      type: "quality",
      quality: "high",
    });
    expect(on.selection).toBe(state.selection);
    for (const type of ["population", "roads"] as const) {
      expect(shownLayers(reducer(on, { type, change: { open: true } })).buildings).toBe(true);
    }
    const reset = reducer(on, { type: "reset-layers" });
    expect([reset.visible.buildings, reset.quality]).toEqual([false, "balanced"]);
  });

  it("hides what would cover the population, and brings it back untouched", () => {
    const open = reducer(state, { type: "population", change: { open: true } });
    const shown = shownLayers(open);
    expect([shown.trains, shown.density, shown.stops, shown.relief]).toEqual(
      new Array(4).fill(false),
    );
    expect([shown.cantons, shown.names, shown.water, shown.roads, shown.paths]).toEqual(
      new Array(5).fill(true),
    );
    const vehicles = shownLayers(reducer(open, { type: "population", change: { vehicles: true } }));
    expect([vehicles.trains, vehicles.rail, vehicles.density]).toEqual([true, true, false]);
    expect(open.visible).toEqual(state.visible);
    expect(shownLayers(reducer(open, { type: "population", change: { open: false } }))).toEqual(
      state.visible,
    );
  });
});
