/** Groups of the service categories the timetable gives, by their official meaning. */
export const SERVICE_GROUPS = [
  "intercity",
  "interregio",
  "regioexpress",
  "suburban",
  "regional",
  "tram",
  "bus",
  "nightbus",
  "replacement",
  "boat",
  "cableway",
  "other",
] as const;
export type ServiceGroup = (typeof SERVICE_GROUPS)[number];

export const GROUP_NAME: Record<ServiceGroup, string> = {
  intercity: "InterCity, EuroCity, TGV",
  interregio: "InterRegio and panorama trains",
  regioexpress: "RegioExpress",
  suburban: "S-Bahn",
  regional: "Regional trains",
  tram: "Trams and metro",
  bus: "Buses",
  nightbus: "Night buses",
  replacement: "Replacement services",
  boat: "Boats",
  cableway: "Cableways and funiculars",
  other: "Special trains and others",
};

const CODES: Record<ServiceGroup, readonly string[]> = {
  intercity: ["IC", "ICE", "EC", "TGV", "RJX", "NJ"],
  interregio: ["IR", "PE"],
  regioexpress: ["RE"],
  suburban: ["S", "SN"],
  regional: ["R", "RB", "TER", "CC"],
  tram: ["T", "M"],
  bus: ["B", "EXB", "BP", "CAR", "RUB", "TX"],
  nightbus: ["BN"],
  replacement: ["EV"],
  boat: ["BAT", "FAE"],
  cableway: ["PB", "GB", "SL", "FUN", "ASC"],
  other: ["EXT", "AG", "ZUG"],
};

const GROUP_OF = new Map(
  SERVICE_GROUPS.flatMap((group) => CODES[group].map((code) => [code, group] as const)),
);

/** A category this atlas has not seen before counts as `other` instead of being guessed. */
export function serviceGroup(category: string): ServiceGroup {
  return GROUP_OF.get(category) ?? "other";
}
