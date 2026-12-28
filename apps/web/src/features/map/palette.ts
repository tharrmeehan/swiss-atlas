import type { TransitMode } from "../../domain/contracts";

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
  select: string;
  selectCasing: string;
  density: readonly [string, string, string, string, string, string];
  /** Scheduled vehicles. Each mode also has a shape of its own. */
  vehicles: Record<TransitMode, string>;
  vehicleCasing: string;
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
    select: "#ffd500",
    selectCasing: "#16252e",
    density: ["#f2eef7", "#d9cfe8", "#b8a5d3", "#9279ba", "#6a4f9a", "#432c70"],
    vehicles: {
      rail: "#cf1f2e",
      tram: "#8c1d5a",
      bus: "#a85a00",
      ferry: "#0a4a78",
      cableway: "#4b3a9b",
    },
    vehicleCasing: "#ffffff",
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
    select: "#ffd500",
    selectCasing: "#0d1a24",
    density: ["#232f45", "#37406a", "#53548c", "#7a6eae", "#a78fcd", "#d9bdeb"],
    vehicles: {
      rail: "#ff6a5c",
      tram: "#f09cc4",
      bus: "#f5b041",
      ferry: "#9fdcff",
      cableway: "#b9a6ff",
    },
    vehicleCasing: "#0a151e",
  },
};

/** Lower bounds of the density classes, in people per km² of land. */
export const DENSITY_BREAKS = [50, 150, 500, 1500, 4000] as const;
