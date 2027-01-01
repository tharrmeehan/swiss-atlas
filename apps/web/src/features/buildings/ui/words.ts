import type { BuildingStatus } from "../model";
import type { Quality } from "../quality";

/** What the layer list and the map say. Nothing while everything is as expected. */
export const STATUS_TEXT: Readonly<Partial<Record<BuildingStatus, string>>> = {
  "waiting-for-zoom": "Zoom in to see buildings",
  loading: "Loading buildings…",
  empty: "No building models published here",
  partial: "Some buildings could not load",
  unavailable: "Buildings could not be loaded",
  unsupported: "This browser cannot show the building models",
};

export const QUALITY_LABEL: Readonly<Record<Quality, string>> = {
  performance: "Performance",
  balanced: "Balanced",
  high: "High",
};

/** Something failed that another attempt may bring. */
export const canRetry = (status: BuildingStatus): boolean =>
  status === "partial" || status === "unavailable";
