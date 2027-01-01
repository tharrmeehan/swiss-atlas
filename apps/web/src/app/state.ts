import type { Activity, Selection } from "../domain/contracts";
import {
  defaultOpacities,
  defaultVisibility,
  LAYER_IDS,
  SERVICE_LAYERS,
  type LayerId,
  type Opacities,
  type Tileset,
} from "../features/layers/registry";
import { DEFAULT_QUALITY, type Quality } from "../features/buildings/quality";
import type { Theme } from "../features/map/palette";
import { DEFAULT_COLOR_MODE, type ColorMode } from "../features/mobility/encoding";
import type { Measure } from "../features/population/measures";
import type { RunName } from "../features/roads/engine/fleet";
import type { RoadMeasure } from "../features/roads/engine/host";

export type MapStatus = "loading" | "ready" | "unsupported";

/** Trips to show, by purpose. */
export type FlowChoice = "none" | "all" | Exclude<Activity, "home">;

export type PopulationState = {
  /** The map shows the fictional population instead of the layers of the atlas. */
  open: boolean;
  measure: Measure;
  flows: FlowChoice;
  /** Scheduled vehicles on top of the population. */
  vehicles: boolean;
  /** Residents on foot, where their ways are known. */
  walkers: boolean;
};

export const defaultPopulation: PopulationState = {
  open: false,
  measure: "present",
  flows: "all",
  vehicles: false,
  walkers: true,
};

export type RoadsState = {
  /** The map shows simulated cars. Never open together with the population. */
  open: boolean;
  run: RunName;
  /** What the colours of roads mean, or `null` for none. */
  measure: RoadMeasure | null;
  cars: boolean;
  /** Scheduled vehicles and fictional walkers on top of the cars. */
  vehicles: boolean;
  walkers: boolean;
};

export const defaultRoads: RoadsState = {
  open: false,
  run: "jams",
  measure: "use",
  cars: true,
  vehicles: false,
  walkers: false,
};

export type ScenariosState = {
  open: boolean;
};

export const defaultScenarios: ScenariosState = {
  open: false,
};

export type AppState = {
  theme: Theme;
  visible: Record<LayerId, boolean>;
  opacity: Opacities;
  /** What the colours of vehicles mean. */
  colorBy: ColorMode;
  /** Of the buildings. Whether they are shown is a layer like any other. */
  quality: Quality;
  selection: Selection | null;
  population: PopulationState;
  roads: RoadsState;
  scenarios: ScenariosState;
  mapStatus: MapStatus;
  /** Tile sources that failed since the last retry. */
  failed: readonly Tileset[];
};

export type Action =
  | { type: "select"; selection: Selection | null }
  | { type: "toggle-layer"; id: LayerId }
  | { type: "set-opacity"; id: LayerId; value: number }
  | { type: "color-by"; mode: ColorMode }
  | { type: "quality"; quality: Quality }
  | { type: "reset-layers" }
  | { type: "population"; change: Partial<PopulationState> }
  | { type: "roads"; change: Partial<RoadsState> }
  | { type: "scenarios"; change: Partial<ScenariosState> }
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
      return {
        ...state,
        visible: defaultVisibility,
        opacity: defaultOpacities,
        colorBy: DEFAULT_COLOR_MODE,
        quality: DEFAULT_QUALITY,
      };
    case "quality":
      return { ...state, quality: action.quality };
    case "color-by":
      return { ...state, colorBy: action.mode };
    case "population":
      return {
        ...state,
        population: { ...state.population, ...action.change },
        ...(action.change.open
          ? { roads: { ...state.roads, open: false }, scenarios: { open: false } }
          : {}),
      };
    case "roads":
      return {
        ...state,
        roads: { ...state.roads, ...action.change },
        ...(action.change.open
          ? { population: { ...state.population, open: false }, scenarios: { open: false } }
          : {}),
      };
    case "scenarios":
      return {
        ...state,
        scenarios: { ...state.scenarios, ...action.change },
        ...(action.change.open
          ? {
              population: { ...state.population, open: false },
              roads: { ...state.roads, open: false },
            }
          : {}),
      };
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

/**
 * Kept under the fictional population and the simulated cars. For the population, at national scale the style leaves only borders, water and
 * names of them; the rest appears at town level, where the colours of the communes fade.
 */
const UNDER_POPULATION: ReadonlySet<LayerId> = new Set([
  "cantons",
  "municipalities",
  "names",
  "water",
  "landcover",
  "roads",
  "paths",
  "rail",
  "tram",
  "stations",
  // They appear where single streets matter and the colours of communes are gone.
  "buildings",
]);

/** Layers the map draws. The switches themselves are left alone, so that closing brings them back. */
export function shownLayers({ visible, population, roads }: AppState): Record<LayerId, boolean> {
  if (!population.open && !roads.open) return visible;
  const services = new Set(SERVICE_LAYERS.map(([layer]) => layer));
  const kept = (id: LayerId) =>
    services.has(id)
      ? (population.open ? population : roads).vehicles
      : UNDER_POPULATION.has(id) || (roads.open && id === "stops");
  return Object.fromEntries(LAYER_IDS.map((id) => [id, visible[id] && kept(id)])) as Record<
    LayerId,
    boolean
  >;
}
