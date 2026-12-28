import type { Atlas } from "./atlas";
import type { Entity } from "./contracts";
import { formatMeasure } from "./format";

const ROAD_CLASS: Record<string, string> = {
  motorway: "Motorway",
  expressway: "Expressway",
  main: "Main road",
  connecting: "Connecting road",
};

/** `H17` is how the source writes main road 17; signs show only the number. */
export function displayName(entity: Entity): string {
  return entity.kind === "road" && /^H\d/.test(entity.name)
    ? `Main road ${entity.name.slice(1)}`
    : entity.name;
}

/** One line that tells two places with the same name apart. */
export function describe(entity: Entity, atlas: Atlas): string {
  const canton = atlas.canton(entity);
  switch (entity.kind) {
    case "country":
      return "Country";
    case "canton":
      return `Canton ${entity.abbreviation ?? ""}`.trim();
    case "municipality":
      return canton ? `Commune in canton ${canton.name}` : "Commune";
    case "station": {
      const commune = atlas.parent(entity);
      return commune && canton
        ? `Railway station in ${commune.name}, ${canton.abbreviation ?? canton.name}`
        : "Railway station";
    }
    case "waterbody":
      return canton
        ? `Lake in canton ${canton.name}`
        : `Lake${entity.areaKm2 === undefined ? "" : `, ${formatMeasure(entity.areaKm2)} km²`}`;
    case "road":
      return ROAD_CLASS[entity.roadClass ?? ""] ?? "Numbered road";
  }
}
