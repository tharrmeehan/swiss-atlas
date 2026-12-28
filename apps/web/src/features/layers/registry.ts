/** The layers a visitor can control. Map styling and the legend both read this list. */
export const LAYER_IDS = [
  "cantons",
  "municipalities",
  "density",
  "names",
  "rail",
  "tram",
  "stations",
  "stops",
  "roads",
  "water",
  "landcover",
  "relief",
] as const;

export type LayerId = (typeof LAYER_IDS)[number];
export type Tileset = "geography" | "landscape" | "mobility" | "relief";

export type LayerDefinition = {
  id: LayerId;
  label: string;
  group: "Geography" | "Mobility" | "Environment";
  tileset: Tileset;
  defaultVisible: boolean;
  /** First zoom level that shows this layer. */
  fromZoom: number;
  /** Initial strength of layers whose intensity can be adjusted. */
  opacity?: number;
  note?: string;
};

export const layers: readonly LayerDefinition[] = [
  {
    id: "cantons",
    label: "Cantons",
    group: "Geography",
    tileset: "geography",
    defaultVisible: true,
    fromZoom: 0,
  },
  {
    id: "municipalities",
    label: "Communes",
    group: "Geography",
    tileset: "geography",
    defaultVisible: true,
    fromZoom: 8.5,
  },
  {
    id: "density",
    label: "Population density",
    group: "Geography",
    tileset: "geography",
    defaultVisible: false,
    fromZoom: 0,
    opacity: 0.85,
    note: "People per km² of land",
  },
  {
    id: "names",
    label: "Place names",
    group: "Geography",
    tileset: "landscape",
    defaultVisible: true,
    fromZoom: 0,
  },
  {
    id: "rail",
    label: "Railways",
    group: "Mobility",
    tileset: "mobility",
    defaultVisible: true,
    fromZoom: 0,
  },
  {
    id: "stations",
    label: "Railway stations",
    group: "Mobility",
    tileset: "mobility",
    defaultVisible: true,
    fromZoom: 0,
  },
  {
    id: "tram",
    label: "Tram and metro",
    group: "Mobility",
    tileset: "mobility",
    defaultVisible: true,
    fromZoom: 9.5,
  },
  {
    id: "stops",
    label: "Other transport stops",
    group: "Mobility",
    tileset: "mobility",
    defaultVisible: false,
    fromZoom: 11,
    note: "Tram, bus, boat, cableway",
  },
  {
    id: "roads",
    label: "Major roads",
    group: "Mobility",
    tileset: "mobility",
    defaultVisible: true,
    fromZoom: 0,
  },
  {
    id: "water",
    label: "Lakes and rivers",
    group: "Environment",
    tileset: "landscape",
    defaultVisible: true,
    fromZoom: 0,
  },
  {
    id: "landcover",
    label: "Land cover",
    group: "Environment",
    tileset: "landscape",
    defaultVisible: true,
    fromZoom: 0,
    opacity: 1,
  },
  {
    id: "relief",
    label: "Terrain relief",
    group: "Environment",
    tileset: "relief",
    defaultVisible: false,
    fromZoom: 0,
    opacity: 0.45,
    note: "Loads images from swisstopo",
  },
];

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
