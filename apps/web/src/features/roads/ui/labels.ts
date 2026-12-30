import { formatMeasure } from "../../../domain/format";
import type { RunName } from "../engine/fleet";
import type { RoadMeasure } from "../engine/host";

export const RUN_LABEL: Record<RunName, string> = {
  jams: "With jams",
  free: "Free roads",
};

export const MEASURE_LABEL: Record<RoadMeasure, string> = {
  use: "Cars per hour",
  wait: "Waiting in jams",
};

/** `07:52:10`, from milliseconds since midnight. */
export function clockText(clock: number, seconds = false): string {
  const total = Math.floor(clock / 1000);
  const part = (value: number) => String(value).padStart(2, "0");
  const text = `${part(Math.floor(total / 3600) % 24)}:${part(Math.floor(total / 60) % 60)}`;
  return seconds ? `${text}:${part(total % 60)}` : text;
}

/** `12 min 5 s`, `40 s` */
export function durationText(milliseconds: number): string {
  const total = Math.round(milliseconds / 1000);
  const [minutes, seconds] = [Math.floor(total / 60), total % 60];
  if (minutes === 0) return `${seconds} s`;
  return seconds === 0 ? `${minutes} min` : `${minutes} min ${seconds} s`;
}

export const speedText = (metres: number, milliseconds: number): string =>
  milliseconds > 0 ? `${Math.round((metres / milliseconds) * 3600)} km/h` : "0 km/h";

export const kilometres = (metres: number): string => `${formatMeasure(metres / 1000)} km`;

export const percent = (share: number): string => `${formatMeasure(share * 100)}%`;

const WINDS = [
  "north",
  "north-east",
  "east",
  "south-east",
  "south",
  "south-west",
  "west",
  "north-west",
];

/** From a heading in radians, clockwise from north. */
export const windName = (heading: number): string =>
  WINDS[((Math.round(heading / (Math.PI / 4)) % 8) + 8) % 8] ?? "north";
