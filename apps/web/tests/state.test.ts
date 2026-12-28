import { describe, expect, it } from "vitest";
import { reducer, type AppState } from "../src/app/state";
import { defaultOpacities, defaultVisibility } from "../src/features/layers/registry";

const state: AppState = {
  theme: "light",
  visible: defaultVisibility,
  opacity: defaultOpacities,
  selection: { kind: "entity", id: "canton:2" },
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

  it("records a failing source once, however many tiles fail", () => {
    const once = reducer(state, { type: "source-failed", tileset: "mobility" });
    expect(reducer(once, { type: "source-failed", tileset: "mobility" })).toBe(once);
    expect(reducer(once, { type: "retry-sources" }).failed).toEqual([]);
  });

  it("gives relief a fresh attempt when it is switched on again", () => {
    const failed = reducer(state, { type: "source-failed", tileset: "relief" });
    expect(reducer(failed, { type: "toggle-layer", id: "relief" }).failed).toEqual([]);
  });
});
