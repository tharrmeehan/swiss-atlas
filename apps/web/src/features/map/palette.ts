import type { TransitMode } from "../../domain/contracts";
import type { ServiceGroup } from "../mobility/categories";

/**
 * Map colours, the single source for both map layers and legend swatches.
 *
 * The daylight sheet follows Swiss national map conventions: green forest, blue water with slanted
 * names, lilac rock. Rail carries the only saturated red, because movement is what this atlas is
 * about. Selection borrows the yellow of Swiss hiking signs.
 */
export type Theme = "light" | "dark";

export type Palette = {
  abroad: string;
  abroadText: string;
  shadow: string;
  land: string;
  forest: string;
  glacier: string;
  rock: string;
  scree: string;
  settlement: string;
  water: string;
  waterLine: string;
  waterText: string;
  border: string;
  cantonText: string;
  text: string;
  textSoft: string;
  halo: string;
  rail: string;
  tram: string;
  stationFill: string;
  stop: string;
  road: string;
  roadCore: string;
  roadText: string;
  /** Detailed streets from zoom 11 on. */
  street: string;
  streetEdge: string;
  path: string;
  select: string;
  selectCasing: string;
  density: readonly [string, string, string, string, string, string];
  /** Fewer people than residents to more, with a neutral middle. */
  change: readonly [string, string, string, string, string, string, string];
  /** What people do: the activities in their order, then being on the way. */
  states: readonly [string, string, string, string, string, string];
  /** Modelled trips between communes. */
  flow: string;
  /** Scheduled vehicles. Each mode also has a shape of its own. */
  vehicles: Record<TransitMode, string>;
  vehicleCasing: string;
  /** Replaces the casing around colours that would vanish against it. */
  vehicleCasingContrast: string;
  /** Lines without a published colour, while the others show theirs. Dull on purpose. */
  unpublished: Record<TransitMode, string>;
  categories: Record<ServiceGroup, string>;
  /** The operators with the most lines, then everybody else. */
  operators: readonly string[];
  otherOperator: string;
  moving: string;
  standing: string;
  /** Simulated cars. Neutral, so that they are not taken for a scheduled service. */
  car: string;
  /** Roads a simulated car may use, while none came by. */
  carRoad: string;
  /** Number of cars in the window, few to many. How busy, not how slow: no red. */
  carUse: readonly [string, string, string, string];
  /** Average wait at the end of a road, short to long. The last one also marks waiting cars. */
  carWait: readonly [string, string, string, string];
  /** Buildings in 3D, in the light and away from it. Quiet, because they are not the subject. */
  buildingRoof: string;
  buildingWall: string;
  buildingShade: string;
};

export const palettes: Record<Theme, Palette> = {
  light: {
    abroad: "#d5dde3",
    abroadText: "#7b8c98",
    shadow: "#5f7482",
    land: "#fbfcf9",
    forest: "#d3e4c7",
    glacier: "#d9f0f7",
    rock: "#dcd9e3",
    scree: "#e9e7ee",
    settlement: "#ece5e5",
    water: "#a6d2e8",
    waterLine: "#74b4d4",
    waterText: "#226c94",
    border: "#4a4257",
    cantonText: "#4a4257",
    text: "#16252e",
    textSoft: "#475a66",
    halo: "#fbfcf9",
    rail: "#cf1f2e",
    tram: "#a3385f",
    stationFill: "#ffffff",
    stop: "#5d6f7a",
    road: "#8c9aa3",
    roadCore: "#f4f6f6",
    roadText: "#50626d",
    street: "#ffffff",
    streetEdge: "#a9b5bc",
    path: "#8b7355",
    select: "#ffd500",
    selectCasing: "#16252e",
    density: ["#f2eef7", "#d9cfe8", "#b8a5d3", "#9279ba", "#6a4f9a", "#432c70"],
    change: ["#1b6480", "#5f9db3", "#b5d2dc", "#f3f1ea", "#f1cb9d", "#d98a45", "#9c4a12"],
    states: ["#c9c1da", "#2b5f8c", "#c98f12", "#6f9440", "#c0507a", "#16252e"],
    flow: "#00594f",
    vehicles: {
      rail: "#cf1f2e",
      tram: "#8c1d5a",
      bus: "#a85a00",
      ferry: "#0a4a78",
      cableway: "#4b3a9b",
    },
    vehicleCasing: "#ffffff",
    vehicleCasingContrast: "#16252e",
    unpublished: {
      rail: "#80575d",
      tram: "#7a5a70",
      bus: "#756550",
      ferry: "#4f6777",
      cableway: "#625d7d",
    },
    categories: {
      intercity: "#c01823",
      interregio: "#b45f06",
      regioexpress: "#77700a",
      regional: "#2e7d32",
      suburban: "#1565a8",
      tram: "#8c1d5a",
      bus: "#5b6b75",
      nightbus: "#2f2a6b",
      replacement: "#00757d",
      boat: "#0a4a78",
      cableway: "#6a4fc0",
      other: "#6b5a4a",
    },
    operators: [
      "#1f5fa8",
      "#c01823",
      "#2e7d32",
      "#a85a00",
      "#6a3fa0",
      "#00757d",
      "#b0237a",
      "#5c6b00",
    ],
    otherOperator: "#6c7a84",
    moving: "#00695c",
    standing: "#b45f06",
    car: "#24303a",
    carRoad: "#7e93a0",
    carUse: ["#8fb4c9", "#4d8bb0", "#1d5d8c", "#0b2f5c"],
    carWait: ["#d9a441", "#cc7722", "#b0441a", "#7f1d3a"],
    buildingRoof: "#e6e2de",
    buildingWall: "#cbc6c3",
    buildingShade: "#a19ca0",
  },
  dark: {
    abroad: "#0d1a24",
    abroadText: "#55697a",
    shadow: "#02070b",
    land: "#1a2b38",
    forest: "#1f3a37",
    glacier: "#34566a",
    rock: "#2c3a4c",
    scree: "#233443",
    settlement: "#33404e",
    water: "#0f4767",
    waterLine: "#2b7299",
    waterText: "#7cc0e2",
    border: "#a8b4c4",
    cantonText: "#b9c5d3",
    text: "#eef4f7",
    textSoft: "#b4c3cd",
    halo: "#14232e",
    rail: "#ff6a5c",
    tram: "#e58bb0",
    stationFill: "#14232e",
    stop: "#94a7b4",
    road: "#6d7f8d",
    roadCore: "#22343f",
    roadText: "#a9bac6",
    street: "#475c6a",
    streetEdge: "#101d26",
    path: "#a08c70",
    select: "#ffd500",
    selectCasing: "#0d1a24",
    density: ["#232f45", "#37406a", "#53548c", "#7a6eae", "#a78fcd", "#d9bdeb"],
    change: ["#86cfe6", "#3f8ba6", "#27505f", "#26343f", "#6b4a2b", "#b97a3d", "#f5b871"],
    states: ["#5a5675", "#6db1e0", "#efc04a", "#a3cc72", "#ee8fae", "#eef4f7"],
    flow: "#6ff0d8",
    vehicles: {
      rail: "#ff6a5c",
      tram: "#f09cc4",
      bus: "#f5b041",
      ferry: "#9fdcff",
      cableway: "#b9a6ff",
    },
    vehicleCasing: "#0a151e",
    vehicleCasingContrast: "#eef4f7",
    unpublished: {
      rail: "#bb9398",
      tram: "#b497ab",
      bus: "#b3a48b",
      ferry: "#94abba",
      cableway: "#a49ec0",
    },
    categories: {
      intercity: "#ff6a5c",
      interregio: "#f5a04a",
      regioexpress: "#d9cf5a",
      regional: "#7ccf82",
      suburban: "#6fb5f2",
      tram: "#f09cc4",
      bus: "#a9b9c4",
      nightbus: "#b0a8ff",
      replacement: "#5cd1d6",
      boat: "#9fdcff",
      cableway: "#c3a6ff",
      other: "#cdb8a0",
    },
    operators: [
      "#7db8f0",
      "#ff7b6e",
      "#7ccf82",
      "#f5b041",
      "#c3a6ff",
      "#5cd1d6",
      "#f59ad0",
      "#cbd65a",
    ],
    otherOperator: "#93a4b0",
    moving: "#5cd6b8",
    standing: "#f5b041",
    car: "#e8eef2",
    carRoad: "#5f7685",
    carUse: ["#3d6f8c", "#5f9fc4", "#93cbea", "#d9f1ff"],
    carWait: ["#8a6a2c", "#d08a2e", "#f0703f", "#ff5d73"],
    buildingRoof: "#5c7082",
    buildingWall: "#45576a",
    buildingShade: "#2b3b4a",
  },
};

/** Lower bounds of the density classes, in people per km² of land. */
export const DENSITY_BREAKS = [50, 150, 500, 1500, 4000] as const;
