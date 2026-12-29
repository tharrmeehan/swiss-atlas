import type { WalkStatus } from "../../../domain/contracts";
import { formatCount, formatMeasure } from "../../../domain/format";

/** Why a trip inside the commune has no way on the map. */
export const STATUS_TEXT: Record<WalkStatus, string> = {
  walked: "walk",
  too_far: "too far to walk in the planned time",
  too_near: "too short for the planned time",
  no_place: "no suitable place in the commune",
};

/** Ways are measured on the network, to ten metres. */
export const formatDistance = (metres: number): string =>
  metres < 995
    ? `${formatCount(Math.round(metres / 10) * 10)} m`
    : `${formatMeasure(metres / 1000)} km`;

export const formatPace = (metres: number, minutes: number): string =>
  `${formatMeasure((metres / minutes) * 0.06)} km/h`;
