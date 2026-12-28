import type { Selection } from "../domain/contracts";
import {
  defaultOpacities,
  defaultVisibility,
  type LayerId,
  type Opacities,
  type Tileset,
} from "../features/layers/registry";
import type { Theme } from "../features/map/palette";

export type MapStatus = "loading" | "ready" | "unsupported";

export type AppState = {
  theme: Theme;
  visible: Record<LayerId, boolean>;
  opacity: Opacities;
  selection: Selection | null;
  mapStatus: MapStatus;
  /** Tile sources that failed since the last retry. */
  failed: readonly Tileset[];
};

export type Action =
  | { type: "select"; selection: Selection | null }
  | { type: "toggle-layer"; id: LayerId }
  | { type: "set-opacity"; id: LayerId; value: number }
  | { type: "reset-layers" }
  | { type: "set-theme"; theme: Theme }
  | { type: "map-status"; status: MapStatus }
  | { type: "source-failed"; tileset: Tileset }
  | { type: "retry-sources" };

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case "select":
      return { ...state, selection: action.selection };
    case "toggle-layer": {
      const visible = { ...state.visible, [action.id]: !state.visible[action.id] };
      // Switching relief off and on again is a fresh attempt.
      const failed =
        action.id === "relief" ? state.failed.filter((name) => name !== "relief") : state.failed;
      return { ...state, visible, failed };
    }
    case "set-opacity":
      return { ...state, opacity: { ...state.opacity, [action.id]: action.value } };
    case "reset-layers":
      return { ...state, visible: defaultVisibility, opacity: defaultOpacities };
    case "set-theme":
      return { ...state, theme: action.theme };
    case "map-status":
      return { ...state, mapStatus: action.status };
    case "source-failed":
      return state.failed.includes(action.tileset)
        ? state
        : { ...state, failed: [...state.failed, action.tileset] };
    case "retry-sources":
      return { ...state, failed: [] };
  }
}
