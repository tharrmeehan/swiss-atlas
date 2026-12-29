import type { ColorAuthority, ColorRegistry, TransitLine } from "../../../domain/contracts";
import type { ColorMode } from "../encoding";

export const COLOR_MODE_NAME: Record<ColorMode, string> = {
  line: "Published line colour",
  mode: "Means of transport",
  category: "Service category",
  operator: "Operator",
  state: "Moving or standing",
};

export type ColorStatus = ColorAuthority | "none";

export const STATUS_NAME: Record<ColorStatus, string> = {
  official: "Official",
  community: "Community",
  none: "Not published",
};

export const statusOf = (line: TransitLine): ColorStatus => line.color?.authority ?? "none";

export const GAP_REASON: Record<NonNullable<TransitLine["gap"]>, string> = {
  not_published: "None of the sources has a colour for this line.",
  ambiguous: "A source has a colour, but not clearly for this line.",
  conflict: "Two official sources give different colours.",
};

/** Percent of scheduled trips per status, over the whole validity of the timetable. */
export function tripShares(registry: ColorRegistry): Record<ColorStatus, number> {
  const trips: Record<ColorStatus, number> = { official: 0, community: 0, none: 0 };
  for (const row of registry.coverage) trips[row.authority ?? "none"] += row.trips;
  const total = trips.official + trips.community + trips.none;
  const percent = (count: number) => (total === 0 ? 0 : (count / total) * 100);
  return {
    official: percent(trips.official),
    community: percent(trips.community),
    none: percent(trips.none),
  };
}
