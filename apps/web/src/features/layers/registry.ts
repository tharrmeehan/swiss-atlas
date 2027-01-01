import type { TransitMode } from "../../domain/contracts";

/** The layers a visitor can control. Map styling and the legend both read this list. */
export const LAYER_IDS = [
  "trains",
  "trams",
  "buses",
  "ferries",
  "cableways",
  "cantons",
  "municipalities",
  "density",
  "names",
  "rail",
  "tram",
  "stations",
  "stops",
  "roads",
  "paths",
  "water",
  "landcover",
  "relief",
  "buildings",
] as const;

export type LayerId = (typeof LAYER_IDS)[number];
export type Tileset = "geography" | "landscape" | "mobility" | "streets" | "roads" | "relief";
/** Models that are no map tiles and report on themselves, see `features/buildings`. */
export type ModelSource = "buildings";

export type LayerDefinition = {
  id: LayerId;
  label: string;
  group: "Services" | "Geography" | "Networks" | "Environment";
  /** Where the layer comes from: map tiles, models, or the timetable of one mode. */
  source: Tileset | ModelSource | { timetable: TransitMode };
  defaultVisible: boolean;
  /** First zoom level that shows this layer. */
  fromZoom: number;
  /** Initial strength of layers whose intensity can be adjusted. */
  opacity?: number;
  note?: string;
};

const service = (id: LayerId, label: string, timetable: TransitMode): LayerDefinition => ({
  id,
  label,
  group: "Services",
  source: { timetable },
  defaultVisible: true,
  fromZoom: 0,
});

export const layers: readonly LayerDefinition[] = [
  service("trains", "Trains", "rail"),
  service("trams", "Trams and metro", "tram"),
  service("buses", "Buses", "bus"),
  service("ferries", "Boats", "ferry"),
  service("cableways", "Cableways and funiculars", "cableway"),
  {
    id: "cantons",
    label: "Cantons",
    group: "Geography",
    source: "geography",
    defaultVisible: true,
    fromZoom: 0,
  },
  {
    id: "municipalities",
    label: "Communes",
    group: "Geography",
    source: "geography",
    defaultVisible: true,
    fromZoom: 8.5,
  },
  {
    id: "density",
    label: "Population density",
    group: "Geography",
    source: "geography",
    defaultVisible: false,
    fromZoom: 0,
    opacity: 0.85,
    note: "People per km² of land",
  },
  {
    id: "names",
    label: "Place names",
    group: "Geography",
    source: "landscape",
    defaultVisible: true,
    fromZoom: 0,
  },
  {
    id: "rail",
    label: "Railways",
    group: "Networks",
    source: "mobility",
    defaultVisible: true,
    fromZoom: 0,
  },
  {
    id: "stations",
    label: "Railway stations",
    group: "Networks",
    source: "mobility",
    defaultVisible: true,
    fromZoom: 0,
  },
  {
    id: "tram",
    label: "Tram and metro lines",
    group: "Networks",
    source: "mobility",
    defaultVisible: true,
    fromZoom: 9.5,
  },
  {
    id: "stops",
    label: "Other transport stops",
    group: "Networks",
    source: "mobility",
    defaultVisible: false,
    fromZoom: 11,
    note: "Tram, bus, boat, cableway",
  },
  {
    id: "roads",
    label: "Roads and streets",
    group: "Networks",
    source: "mobility",
    defaultVisible: true,
    fromZoom: 0,
  },
  {
    id: "paths",
    label: "Footpaths and tracks",
    group: "Networks",
    source: "streets",
    defaultVisible: true,
    fromZoom: 13,
    note: "Mapped, not checked for access",
  },
  {
    id: "water",
    label: "Lakes and rivers",
    group: "Environment",
    source: "landscape",
    defaultVisible: true,
    fromZoom: 0,
  },
  {
    id: "landcover",
    label: "Land cover",
    group: "Environment",
    source: "landscape",
    defaultVisible: true,
    fromZoom: 0,
    opacity: 1,
  },
  {
    id: "relief",
    label: "Terrain relief",
    group: "Environment",
    source: "relief",
    defaultVisible: false,
    fromZoom: 0,
    opacity: 0.45,
    note: "Loads images from swisstopo",
  },
  {
    id: "buildings",
    label: "3D buildings",
    group: "Environment",
    source: "buildings",
    defaultVisible: false,
    fromZoom: 0,
    note: "Loads models from swisstopo",
  },
];

/** Which layer switches the vehicles of which mode. */
export const SERVICE_LAYERS: readonly (readonly [LayerId, TransitMode])[] = layers.flatMap(
  ({ id, source }) => (typeof source === "object" ? [[id, source.timetable] as const] : []),
);

export const defaultVisibility = Object.fromEntries(
  layers.map((layer) => [layer.id, layer.defaultVisible]),
) as Record<LayerId, boolean>;

export type Opacities = Partial<Record<LayerId, number>>;

export const defaultOpacities: Opacities = Object.fromEntries(
  layers.flatMap((layer) => (layer.opacity === undefined ? [] : [[layer.id, layer.opacity]])),
);

export function isLayerId(value: string): value is LayerId {
  return (LAYER_IDS as readonly string[]).includes(value);
}
