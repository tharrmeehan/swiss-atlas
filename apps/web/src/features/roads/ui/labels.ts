import {
  ROAD_KINDS,
  ROAD_STATUSES,
  type RoadKind,
  type RoadManifest,
  type RoadStatus,
} from "../../../domain/contracts";
import { formatMeasure } from "../../../domain/format";
import type { RoadRecords } from "../data/roads";
import type { RunName } from "../engine/drives";

/** What became of a trip, for the resident who makes it. */
export const STATUS_TEXT: Record<RoadStatus, string> = {
  driving: "by simulated car",
  on_foot: "on foot, with a walking route",
  walks_today: "the resident already has a walk that day",
  leaves_area: "leads out of the region",
  not_eligible: "resident under 25, left out of the car model",
  not_selected: "not drawn for the car model",
  car_in_use: "the car of the household was away",
  too_near: "too short for a car",
  no_anchor: "no street to start or arrive",
  unreachable: "no permitted route",
  edge_of_extract: "route too close to the edge of the road data",
  too_late: "a drive would take longer than the plan allows",
};

export const statusText = (code: number): string =>
  STATUS_TEXT[ROAD_STATUSES[code] ?? "unreachable"];

const KIND: Record<RoadKind, string> = {
  motorway: "Motorway",
  ramp: "Motorway access",
  expressway: "Expressway",
  primary: "Main road",
  secondary: "Secondary road",
  tertiary: "Connecting road",
  minor: "Minor road",
  residential: "Residential street",
  living_street: "Shared street",
};
export const kindName = (code: number): string => KIND[ROAD_KINDS[code] ?? "minor"];

export function roadName({ segments }: RoadRecords, segment: number): string {
  const [name, ref] = [segments.name(segment), segments.ref(segment)];
  const number = ref?.replaceAll(";", ", ");
  if (name && number) return `${name}, road ${number}`;
  return name ?? number ?? kindName(segments.kind[segment] ?? 0);
}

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
  `${Math.round((metres / milliseconds) * 3600)} km/h`;

export const kilometres = (metres: number): string => `${formatMeasure(metres / 1000)} km`;

export function runLabel(run: RunName, manifest: RoadManifest | null): string {
  return run === "limited" && manifest?.comparison
    ? `Limit at ${manifest.comparison.name}`
    : "Free flow";
}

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
