import { ROAD_KINDS, type RoadKind } from "../../../domain/contracts";
import type { Network } from "./network";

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

export function roadName({ texts, name, ref, kind }: Network, segment: number): string {
  const text = (code: number | undefined) => (code ? texts[code - 1] : undefined);
  const own = text(name[segment]);
  const number = text(ref[segment])?.replaceAll(";", ", ");
  if (own && number) return `${own}, road ${number}`;
  return own ?? number ?? kindName(kind[segment] ?? 0);
}
