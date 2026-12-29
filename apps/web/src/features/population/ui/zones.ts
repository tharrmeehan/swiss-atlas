import type { Atlas } from "../../../domain/atlas";
import type { Entity } from "../../../domain/contracts";
import type { LoadedPopulation } from "../model";

/**
 * Zones in which people count as present in a place. For a canton that includes the commune the source
 * does not name. The last zone (outside or unknown) is never counted as present in the country.
 */
export function placesOf(
  entity: Entity,
  zones: readonly number[],
  { records }: LoadedPopulation,
): number[] {
  if (entity.kind === "country")
    return Array.from({ length: records.zones - 1 }, (_, zone) => zone);
  return entity.kind === "canton"
    ? [...zones, records.communes + Number(entity.officialCode) - 1]
    : [...zones];
}

/** Communes a place consists of. Empty for anything that is not a commune, canton or country. */
export function zonesOf(entity: Entity, atlas: Atlas, { zoneOf }: LoadedPopulation): number[] {
  const communes =
    entity.kind === "municipality"
      ? [entity]
      : entity.kind === "canton"
        ? atlas.children(entity.id, "municipality")
        : entity.kind === "country"
          ? atlas.entities.filter(({ kind }) => kind === "municipality")
          : [];
  return communes.flatMap(({ id }) => zoneOf.get(id) ?? []).sort((a, b) => a - b);
}
