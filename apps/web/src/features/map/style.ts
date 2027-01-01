/**
 * Builds the complete MapLibre style from application state.
 *
 * The style is a pure function of state and MapLibre applies only the difference. Toggling a layer
 * or switching the theme can therefore never add a layer twice or lose the selection.
 */
import mediumFont from "@fontsource/instrument-sans/files/instrument-sans-latin-500-normal.woff2?url";
import semiboldFont from "@fontsource/instrument-sans/files/instrument-sans-latin-600-normal.woff2?url";
import waterFont from "@fontsource/instrument-sans/files/instrument-sans-latin-500-italic.woff2?url";
import type {
  ExpressionSpecification,
  FilterSpecification,
  LayerSpecification,
  SourceSpecification,
  StyleSpecification,
} from "maplibre-gl";
import type { FeatureCollection } from "geojson";
import { dataUrl } from "../../domain/load";
import type { LayerId, Opacities } from "../layers/registry";
import type { Measure } from "../population/measures";
import type { RoadMeasure } from "../roads/engine/host";
import { DENSITY_BREAKS, palettes, type Palette, type Theme } from "./palette";

/**
 * Simulated cars. How many came along each road is not part of the style: it changes all the time and
 * reaches the map as feature states `forward` and `backward`, classes from 0 to 4.
 */
export type RoadStyle = {
  /** What the colours of roads mean, or `null` for none. */
  measure: RoadMeasure | null;
  /** The hour is loaded. Otherwise roads are dashed, because an empty one would claim that nobody came. */
  known: boolean;
  /** Entities that make up the region. */
  area: readonly string[];
  selectedEdge: number | null;
};

export type MapStyleState = {
  theme: Theme;
  visible: Record<LayerId, boolean>;
  opacity: Opacities;
  selectedId: string | null;
  /** Vector tiles are unavailable; draw the simplified cantons instead. */
  fallback: boolean;
  /** The way and the stops of the selected journey, or the selected walk with its ends. */
  journey: FeatureCollection | null;
  /** Colour of the line the journey belongs to. Without one the way is drawn as selected. */
  journeyColor: string | null;
  /**
   * The fictional population. The colour class of each commune is not part of the style: it changes
   * every simulated minute and reaches the map as feature state `population`.
   */
  population: { measure: Measure } | null;
  /** Trips between communes, see `flowFeatures`. */
  flows: FeatureCollection | null;
  roads: RoadStyle | null;
  /** Stations with what a scenario changes there, see `impactPoints`. */
  impact: FeatureCollection | null;
};

/** Vehicles are drawn below the first label, so that names stay readable. */
export const FIRST_LABEL = "neighbour-label";

/** Buildings stand on the ground and its lines. What was chosen and places stay above their roofs. */
export const ABOVE_BUILDINGS = "selected-canton-fill";

const MEDIUM = ["Atlas Medium"];
const SEMIBOLD = ["Atlas SemiBold"];
const WATER = ["Atlas Water"];

const RELIEF_TILES =
  "https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissalti3d-reliefschattierung/default/current/3857/{z}/{x}/{y}.png";

/** Detailed streets take over from the generalised roads at this zoom. Never both at once. */
const STREET_ZOOM = 11;
/** With the population open, streets wait until its colours start to fade. */
const TOWN_ZOOM = 12;
export const STREET_LAYERS: ReadonlySet<string> = new Set(["street", "track", "path"]);

/** Layers that answer clicks, in the order they win when several lie under the pointer. */
export const PICK_ORDER = [
  "impact-point",
  "station",
  "stop",
  "rail",
  "tram",
  "car-road-forward",
  "car-road-backward",
  "road",
  "street",
  "track",
  "path",
  "lake",
  "municipality-area",
  "canton-area",
] as const;

const NEIGHBOURS: [string, number, number][] = [
  ["Deutschland", 9.0, 48.12],
  ["France", 5.72, 47.18],
  ["Italia", 9.05, 45.6],
  ["Österreich", 10.35, 47.3],
  ["Liechtenstein", 9.555, 47.145],
];

export function buildStyle(state: MapStyleState): StyleSpecification {
  const colors = palettes[state.theme];
  return {
    version: 8,
    name: "Swiss Atlas",
    "font-faces": {
      "Atlas Medium": absolute(mediumFont),
      "Atlas SemiBold": absolute(semiboldFont),
      "Atlas Water": absolute(waterFont),
    },
    transition: { duration: 200, delay: 0 },
    sources: sources(state),
    layers: [
      { id: "abroad", type: "background", paint: { "background-color": colors.abroad } },
      ...(state.fallback ? fallbackLayers(colors) : []),
      ...landLayers(state, colors),
      ...reliefLayers(state),
      ...waterLayers(state, colors),
      ...borderLayers(state, colors),
      ...networkLayers(state, colors),
      ...carRoadLayers(state, colors),
      ...selectionLayers(state, colors),
      ...selectedCarRoadLayers(state, colors),
      ...flowLayers(state, colors),
      ...journeyLayers(state, colors),
      ...pointLayers(state, colors),
      ...impactLayers(state, colors),
      ...labelLayers(state, colors),
      ...impactLabels(state, colors),
    ],
  };
}

function absolute(url: string): string {
  return new URL(url, document.baseURI).href;
}

function sources(state: MapStyleState): Record<string, SourceSpecification> {
  const tiles = (name: string): SourceSpecification => ({
    type: "vector",
    url: `pmtiles://${dataUrl(`${name}.pmtiles`)}`,
    promoteId: "id",
  });
  const result: Record<string, SourceSpecification> = {
    geography: tiles("geography"),
    landscape: tiles("landscape"),
    mobility: tiles("mobility"),
    // Streets have a number of their own instead of a text id, which a million of them can afford.
    streets: { type: "vector", url: `pmtiles://${dataUrl("streets.pmtiles")}` },
    neighbours: {
      type: "geojson",
      data: {
        type: "FeatureCollection",
        features: NEIGHBOURS.map(([name, lon, lat]) => ({
          type: "Feature",
          properties: { name },
          geometry: { type: "Point", coordinates: [lon, lat] },
        })),
      },
    },
  };
  // Numbered like the streets.
  if (state.roads)
    result.roads = { type: "vector", url: `pmtiles://${dataUrl("full/roads.pmtiles")}` };
  if (state.journey) result.journey = { type: "geojson", data: state.journey };
  if (state.impact) result.impact = { type: "geojson", data: state.impact };
  // The direction of an arc is a gradient along it, which needs measured lines.
  if (state.flows) result.flows = { type: "geojson", data: state.flows, lineMetrics: true };
  if (state.fallback) {
    result.fallback = { type: "geojson", data: dataUrl("fallback.geojson"), promoteId: "id" };
  }
  // Added only on request: this is the one layer that contacts a third party.
  if (state.visible.relief) {
    result.relief = {
      type: "raster",
      tiles: [RELIEF_TILES],
      tileSize: 256,
      minzoom: 6,
      maxzoom: 15,
      bounds: [5.9, 45.8, 10.5, 47.85],
    };
  }
  return result;
}

const visibility = (on: boolean) => ({ visibility: on ? ("visible" as const) : ("none" as const) });

const byZoom = (...stops: number[]): ExpressionSpecification =>
  ["interpolate", ["exponential", 1.4], ["zoom"], ...stops] as unknown as ExpressionSpecification;

const isSelected = (id: string | null): FilterSpecification => ["==", ["get", "id"], id ?? ""];

/** Colour per class of the shown measure. Communes without a value stay as they are. */
function populationLayers({ population }: MapStyleState, colors: Palette): LayerSpecification[] {
  if (!population) return [];
  const steps = population.measure === "change" ? colors.change : colors.density;
  return [
    {
      id: "population",
      type: "fill",
      source: "geography",
      "source-layer": "municipality",
      maxzoom: 13.5,
      paint: {
        "fill-antialias": false,
        // Where single streets matter, one colour for a whole commune says nothing any more.
        "fill-opacity": ["interpolate", ["linear"], ["zoom"], TOWN_ZOOM, 1, 13.5, 0],
        "fill-color": [
          "match",
          ["coalesce", ["feature-state", "population"], -1],
          ...steps.flatMap((color, index) => [index, color]),
          "rgba(0, 0, 0, 0)",
        ] as unknown as ExpressionSpecification,
      },
    },
  ];
}

function landLayers(state: MapStyleState, colors: Palette): LayerSpecification[] {
  const { visible, opacity } = state;
  return [
    {
      id: "country-shadow",
      type: "line",
      source: "geography",
      "source-layer": "country",
      layout: { "line-join": "round" },
      paint: {
        "line-color": colors.shadow,
        "line-width": byZoom(5, 6, 9, 22),
        "line-blur": byZoom(5, 6, 9, 22),
        "line-opacity": 0.45,
      },
    },
    {
      id: "land",
      type: "fill",
      source: "geography",
      "source-layer": "country",
      paint: { "fill-color": colors.land, "fill-antialias": false },
    },
    {
      id: "landcover",
      type: "fill",
      source: "landscape",
      "source-layer": "landcover",
      layout: visibility(visible.landcover),
      paint: {
        "fill-antialias": false,
        "fill-opacity": opacity.landcover ?? 1,
        "fill-color": [
          "match",
          ["get", "cover"],
          "forest",
          colors.forest,
          "glacier",
          colors.glacier,
          "rock",
          colors.rock,
          "scree",
          colors.scree,
          colors.settlement,
        ],
      },
    },
    {
      id: "density",
      type: "fill",
      source: "geography",
      "source-layer": "municipality",
      layout: visibility(visible.density),
      paint: {
        "fill-antialias": false,
        "fill-opacity": opacity.density ?? 1,
        "fill-color": [
          "step",
          ["get", "density"],
          colors.density[0],
          ...DENSITY_BREAKS.flatMap((limit, index) => [limit, colors.density[index + 1]]),
        ] as unknown as ExpressionSpecification,
      },
    },
    ...populationLayers(state, colors),
  ];
}

function reliefLayers({ visible, opacity, theme }: MapStyleState): LayerSpecification[] {
  if (!visible.relief) return [];
  return [
    {
      id: "relief",
      type: "raster",
      source: "relief",
      paint: {
        "raster-opacity": opacity.relief ?? 0.45,
        "raster-brightness-max": theme === "dark" ? 0.6 : 1,
        "raster-contrast": 0.1,
      },
    },
  ];
}

function waterLayers({ visible }: MapStyleState, colors: Palette): LayerSpecification[] {
  return [
    {
      id: "river",
      type: "line",
      source: "landscape",
      "source-layer": "river",
      layout: { ...visibility(visible.water), "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": colors.waterLine,
        "line-width": [
          "interpolate",
          ["exponential", 1.4],
          ["zoom"],
          5,
          ["match", ["get", "size"], 4, 0.8, 0.3],
          9,
          ["match", ["get", "size"], 4, 2, 5, 1.4, 6, 1, 0.6],
          13,
          ["match", ["get", "size"], 4, 6, 5, 4, 6, 3, 7, 2, 1.2],
        ],
      },
    },
    {
      id: "lake",
      type: "fill",
      source: "landscape",
      "source-layer": "lake",
      layout: visibility(visible.water),
      paint: { "fill-color": colors.water, "fill-outline-color": colors.waterLine },
    },
  ];
}

function borderLayers(state: MapStyleState, colors: Palette): LayerSpecification[] {
  const { visible, population } = state;
  const hover = (strength: number): ExpressionSpecification => [
    "case",
    ["boolean", ["feature-state", "hover"], false],
    strength,
    0,
  ];
  return [
    {
      id: "canton-area",
      type: "fill",
      source: "geography",
      "source-layer": "canton",
      layout: visibility(visible.cantons),
      paint: {
        "fill-color": colors.border,
        "fill-opacity": hover(0.07),
        "fill-antialias": false,
      },
    },
    {
      id: "municipality-area",
      type: "fill",
      source: "geography",
      "source-layer": "municipality",
      // The population is shown by commune at every zoom, so a click has to find one, too.
      minzoom: population ? 0 : 8.5,
      layout: visibility(visible.municipalities || population !== null),
      paint: {
        "fill-color": colors.border,
        "fill-opacity": hover(0.09),
        "fill-antialias": false,
      },
    },
    {
      id: "municipality-border",
      type: "line",
      source: "geography",
      "source-layer": "border",
      minzoom: 8.5,
      filter: ["==", ["get", "level"], "municipality"],
      layout: { ...visibility(visible.municipalities), "line-join": "round" },
      paint: {
        "line-color": colors.border,
        "line-opacity": ["interpolate", ["linear"], ["zoom"], 8.5, 0, 9.2, 0.3, 12, 0.45],
        "line-width": byZoom(8.5, 0.5, 13, 1.2),
        "line-dasharray": [4, 2],
      },
    },
    {
      id: "canton-border",
      type: "line",
      source: "geography",
      "source-layer": "border",
      filter: ["==", ["get", "level"], "canton"],
      layout: { ...visibility(visible.cantons), "line-join": "round" },
      paint: {
        "line-color": colors.border,
        "line-opacity": 0.6,
        "line-width": byZoom(5, 0.6, 8, 1.1, 13, 2.6),
      },
    },
    {
      id: "country-border",
      type: "line",
      source: "geography",
      "source-layer": "border",
      filter: ["==", ["get", "level"], "country"],
      layout: { "line-join": "round" },
      paint: { "line-color": colors.border, "line-width": byZoom(5, 1, 8, 1.7, 13, 3.6) },
    },
  ];
}

/** Lines step back while something moves on or beside them. */
const networkOpacity = ({ population, roads }: MapStyleState, busy: boolean) =>
  // Between coloured roads, red railways would look like jams.
  roads ? 0.25 : busy || population ? 0.55 : 1;

const NARROW: ExpressionSpecification = ["!=", ["get", "gauge"], "1435 mm"];
const IN_TUNNEL: ExpressionSpecification = ["case", ["get", "tunnel"], 0.35, 1];

/** Under the population, networks only appear at town level, unless vehicles need their lines. */
const nearZoom = ({ population, visible }: MapStyleState) =>
  population && !visible.trains ? TOWN_ZOOM : 0;

/** Line widths over zoom 11, 13, 15 and 17 by kind of street. The last one is close to scale. */
const STREET_WIDTH = {
  motorway: [2.6, 5, 11, 24],
  expressway: [2.4, 4.6, 10, 22],
  ramp: [1, 2.6, 6, 14],
  wide: [1.4, 3.6, 9, 24],
  medium: [1, 2.8, 7, 18],
  street: [0.7, 2, 5.5, 14],
  other: [0.5, 1.4, 4, 9],
} as const;

function streetWidth(extra: number): ExpressionSpecification {
  const { other, ...kinds } = STREET_WIDTH;
  const at = (index: 0 | 1 | 2 | 3) => [
    "match",
    ["get", "kind"],
    ...Object.entries(kinds).flatMap(([kind, widths]) => [kind, widths[index] + extra]),
    other[index] + extra,
  ];
  return [
    "interpolate",
    ["exponential", 1.4],
    ["zoom"],
    ...([11, 13, 15, 17] as const).flatMap((zoom, index) => [zoom, at(index as 0 | 1 | 2 | 3)]),
  ] as unknown as ExpressionSpecification;
}

const ANY_PATH: ExpressionSpecification = [
  "in",
  ["get", "kind"],
  ["literal", ["track", "path", "unmarked"]],
];
const MOTORWAY: ExpressionSpecification = [
  "in",
  ["get", "kind"],
  ["literal", ["motorway", "expressway", "ramp"]],
];
const UNDER_GROUND: ExpressionSpecification = [
  "case",
  ["==", ["get", "structure"], "tunnel"],
  0.35,
  1,
];

/** Every mapped street and path. What is drawn here says nothing about who may use it. */
function streetLayers(state: MapStyleState, colors: Palette): LayerSpecification[] {
  const { visible, population } = state;
  const street = (id: string, motorway: string, other: string, extra: number) =>
    ({
      id,
      type: "line",
      source: "streets",
      "source-layer": "street",
      minzoom: population ? TOWN_ZOOM : STREET_ZOOM,
      filter: ["!", ANY_PATH],
      layout: {
        ...visibility(visible.roads),
        "line-join": "round",
        "line-cap": "round",
        // Large roads lie on top where they meet small ones.
        "line-sort-key": [
          "match",
          ["get", "kind"],
          ["motorway", "expressway"],
          4,
          ["ramp", "wide"],
          3,
          "medium",
          2,
          "street",
          1,
          0,
        ],
      },
      paint: {
        "line-color": ["case", MOTORWAY, motorway, other],
        "line-opacity": UNDER_GROUND,
        "line-width": streetWidth(extra),
      },
    }) satisfies LayerSpecification;
  const path = (id: string, kinds: string[], dash?: number[]) =>
    ({
      id,
      type: "line",
      source: "streets",
      "source-layer": "street",
      minzoom: 13,
      filter: ["in", ["get", "kind"], ["literal", kinds]],
      layout: { ...visibility(visible.paths), "line-join": "round" },
      paint: {
        "line-color": colors.path,
        "line-opacity": UNDER_GROUND,
        "line-width": byZoom(13, 0.8, 15, 1.5, 17, 3),
        ...(dash ? { "line-dasharray": dash } : {}),
      },
    }) satisfies LayerSpecification;
  return [
    path("track", ["track"]),
    path("path", ["path", "unmarked"], [3, 1.6]),
    street("street-edge", colors.road, colors.streetEdge, 1.2),
    street("street", colors.roadCore, colors.street, 0),
  ];
}

function networkLayers(state: MapStyleState, colors: Palette): LayerSpecification[] {
  const { visible, population } = state;
  const near = nearZoom(state);
  const roads = population ? ("none" as const) : visibility(visible.roads).visibility;
  const major: FilterSpecification = [
    "in",
    ["get", "road_class"],
    ["literal", ["motorway", "expressway"]],
  ];
  return [
    {
      id: "road",
      type: "line",
      source: "mobility",
      "source-layer": "road",
      maxzoom: STREET_ZOOM,
      layout: { visibility: roads, "line-join": "round", "line-cap": "round" },
      paint: {
        "line-color": colors.road,
        "line-opacity": IN_TUNNEL,
        "line-width": [
          "interpolate",
          ["exponential", 1.4],
          ["zoom"],
          5,
          ["match", ["get", "road_class"], "motorway", 1, 0.5],
          9,
          ["match", ["get", "road_class"], "motorway", 3.2, "expressway", 2.6, "main", 1.2, 0.6],
          13,
          ["match", ["get", "road_class"], "motorway", 9, "expressway", 8, "main", 5, 3],
        ],
      },
    },
    {
      id: "road-core",
      type: "line",
      source: "mobility",
      "source-layer": "road",
      minzoom: 8,
      maxzoom: STREET_ZOOM,
      filter: ["all", major, ["!", ["get", "tunnel"]]],
      layout: { visibility: roads, "line-join": "round", "line-cap": "round" },
      paint: { "line-color": colors.roadCore, "line-width": byZoom(8, 0.8, 9, 1.4, 13, 5.5) },
    },
    ...streetLayers(state, colors),
    {
      id: "tram",
      type: "line",
      source: "mobility",
      "source-layer": "rail",
      minzoom: Math.max(9.5, near),
      filter: ["!=", ["get", "network"], "rail"],
      layout: { ...visibility(visible.tram), "line-join": "round" },
      paint: {
        "line-color": colors.tram,
        "line-opacity": networkOpacity(state, visible.trams),
        "line-width": byZoom(9.5, 0.7, 13, 2),
      },
    },
    {
      id: "rail-casing",
      type: "line",
      source: "mobility",
      "source-layer": "rail",
      minzoom: Math.max(8, near),
      filter: ["==", ["get", "network"], "rail"],
      layout: { ...visibility(visible.rail), "line-join": "round" },
      paint: { "line-color": colors.halo, "line-width": byZoom(8, 2.6, 13, 6.5) },
    },
    {
      id: "rail",
      type: "line",
      source: "mobility",
      "source-layer": "rail",
      minzoom: near,
      filter: ["==", ["get", "network"], "rail"],
      layout: { ...visibility(visible.rail), "line-join": "round", "line-cap": "round" },
      paint: {
        "line-color": colors.rail,
        "line-opacity": networkOpacity(state, visible.trains),
        "line-width": [
          "interpolate",
          ["exponential", 1.4],
          ["zoom"],
          5,
          ["case", NARROW, 0.5, [">", ["get", "tracks"], 1], 1.1, 0.7],
          8,
          ["case", NARROW, 0.9, [">", ["get", "tracks"], 1], 2, 1.3],
          13,
          ["case", NARROW, 2, [">", ["get", "tracks"], 1], 4, 2.8],
        ],
      },
    },
  ];
}

/** Pixels between the middle of a road and each of its directions, over zoom 9, 13 and 17. */
const SIDE = [0.9, 1.9, 6] as const;

const CAR_ROADS = { source: "roads", "source-layer": "car_road" } as const;

const carOffset = (sign: 1 | -1, scale = 1): ExpressionSpecification =>
  [
    "interpolate",
    ["linear"],
    ["zoom"],
    ...([9, 13, 17] as const).flatMap((zoom, index) => [
      zoom,
      ["case", ["==", ["get", "direction"], "both"], sign * (SIDE[index] ?? 0) * scale, 0],
    ]),
  ] as unknown as ExpressionSpecification;

/**
 * Roads of the simulated cars, one line per direction. Cars drive on the right, so each direction lies
 * on its own right-hand side. One-way roads keep to the middle.
 */
function carRoadLayers({ roads }: MapStyleState, colors: Palette): LayerSpecification[] {
  if (!roads) return [];
  const area: FilterSpecification = ["in", ["get", "id"], ["literal", [...roads.area]]];
  const region = (level: "canton" | "municipality"): LayerSpecification => ({
    id: `car-region-${level}`,
    type: "line",
    source: "geography",
    "source-layer": level,
    filter: area,
    layout: { "line-join": "round" },
    paint: {
      "line-color": colors.carUse[2],
      "line-width": byZoom(6, 1.6, 12, 3.5),
      "line-dasharray": [3, 1.5],
    },
  });
  const direction = (name: "forward" | "backward"): LayerSpecification => {
    const level: ExpressionSpecification = ["coalesce", ["feature-state", name], 0];
    const width = (thin: number, step: number) => ["+", thin, ["*", step, level]];
    return {
      id: `car-road-${name}`,
      type: "line",
      ...CAR_ROADS,
      minzoom: 6,
      filter: ["in", ["get", "direction"], ["literal", ["both", name]]],
      layout: { "line-join": "round" },
      paint: {
        "line-color": [
          "match",
          level,
          ...(roads.measure === "wait" ? colors.carWait : colors.carUse).flatMap((color, index) => [
            index + 1,
            color,
          ]),
          colors.carRoad,
        ] as unknown as ExpressionSpecification,
        "line-opacity": ["case", [">", level, 0], 1, 0],
        "line-offset": carOffset(name === "forward" ? 1 : -1),
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          6,
          width(0.1, 0.22),
          9,
          width(0.6, 0.45),
          13,
          width(1.6, 0.7),
          17,
          width(5, 1.4),
        ] as unknown as ExpressionSpecification,
      },
    };
  };
  return [
    region("canton"),
    region("municipality"),
    {
      id: "car-road",
      type: "line",
      ...CAR_ROADS,
      minzoom: 6,
      layout: { "line-join": "round" },
      paint: {
        "line-color": colors.carRoad,
        "line-opacity": roads.measure ? 0.75 : 0.4,
        "line-width": byZoom(6, 0.2, 8, 0.4, 13, 1, 17, 2),
        ...(roads.measure && !roads.known ? { "line-dasharray": [2, 3] } : {}),
      },
    },
    // Invisible without the use of roads, but still there for clicks.
    direction("forward"),
    direction("backward"),
  ];
}

/** The chosen direction of a road. Above buildings, like everything that was chosen. */
function selectedCarRoadLayers({ roads }: MapStyleState, colors: Palette): LayerSpecification[] {
  if (!roads || roads.selectedEdge === null) return [];
  const edge = roads.selectedEdge;
  const selected = (part: "casing" | "line"): LayerSpecification => {
    return {
      id: `selected-car-road-${part}`,
      type: "line",
      ...CAR_ROADS,
      filter: ["==", ["id"], edge >> 1],
      layout: { "line-join": "round", "line-cap": "round" },
      paint: {
        "line-color": part === "casing" ? colors.selectCasing : colors.select,
        "line-offset": carOffset((edge & 1) === 0 ? 1 : -1, 1.6),
        "line-width": byZoom(9, part === "casing" ? 5 : 2.6, 17, part === "casing" ? 13 : 9),
      },
    };
  };
  return [selected("casing"), selected("line")];
}

function selectionLayers(
  { selectedId, population }: MapStyleState,
  colors: Palette,
): LayerSpecification[] {
  const id = selectedId ?? "";
  const outline = (
    name: string,
    source: string,
    sourceLayer: string,
    filter: FilterSpecification,
    width: [number, number],
    zooms: { minzoom?: number; maxzoom?: number } = {},
  ): LayerSpecification[] =>
    (["casing", "line"] as const).map((part) => ({
      id: `selected-${name}-${part}`,
      type: "line",
      source,
      "source-layer": sourceLayer,
      ...zooms,
      filter,
      layout: { "line-join": "round", "line-cap": "round" },
      paint: {
        "line-color": part === "casing" ? colors.selectCasing : colors.select,
        "line-width": byZoom(
          6,
          part === "casing" ? width[0] + 2.4 : width[0],
          13,
          part === "casing" ? width[1] + 3 : width[1],
        ),
      },
    }));
  const area = (name: string, sourceLayer: string): LayerSpecification => ({
    id: `selected-${name}-fill`,
    type: "fill",
    source: "geography",
    "source-layer": sourceLayer,
    filter: isSelected(selectedId),
    paint: {
      "fill-color": colors.select,
      // A tint would shift the selected commune to another colour class.
      "fill-opacity": population ? 0 : 0.16,
      "fill-antialias": false,
    },
  });
  const ref = `;${id.startsWith("road:") ? id.slice(5) : "-"};`;
  const route: FilterSpecification = ["in", ref, ["get", "refs"]];
  const street: FilterSpecification = id.startsWith("street:")
    ? ["==", ["id"], Number(id.slice(7))]
    : ["in", ref, ["coalesce", ["get", "refs"], ""]];
  return [
    area("canton", "canton"),
    area("municipality", "municipality"),
    ...outline("country", "geography", "country", isSelected(selectedId), [2, 3]),
    ...outline("canton", "geography", "canton", isSelected(selectedId), [2, 3]),
    ...outline("municipality", "geography", "municipality", isSelected(selectedId), [2, 3]),
    ...outline("lake", "landscape", "lake", isSelected(selectedId), [2, 3]),
    ...outline("road", "mobility", "road", route, [2, 6], { maxzoom: STREET_ZOOM }),
    ...outline("street", "streets", "street", street, [2, 6], { minzoom: STREET_ZOOM }),
    ...outline("rail", "mobility", "rail", isSelected(selectedId), [3, 6]),
  ];
}

function flowLayers({ flows }: MapStyleState, colors: Palette): LayerSpecification[] {
  if (!flows) return [];
  const between: FilterSpecification = ["==", ["get", "kind"], "between"];
  // Between streets, an arc or ring at the centre of a commune would look like a place.
  const maxzoom = 13.5;
  const width = (extra: number): ExpressionSpecification => ["+", ["get", "width"], extra];
  return [
    {
      id: "flow-casing",
      type: "line",
      source: "flows",
      maxzoom,
      filter: between,
      layout: { "line-cap": "round" },
      paint: { "line-color": colors.halo, "line-width": width(2), "line-opacity": 0.55 },
    },
    {
      id: "flow",
      type: "line",
      source: "flows",
      maxzoom,
      filter: between,
      layout: { "line-cap": "round" },
      paint: {
        "line-width": width(0),
        "line-gradient": [
          "interpolate",
          ["linear"],
          ["line-progress"],
          0,
          transparent(colors.flow, 0.12),
          1,
          colors.flow,
        ],
      },
    },
    {
      id: "flow-within",
      type: "circle",
      source: "flows",
      maxzoom,
      filter: ["==", ["get", "kind"], "within"],
      paint: {
        "circle-color": "rgba(0, 0, 0, 0)",
        "circle-radius": width(0),
        "circle-stroke-color": colors.flow,
        "circle-stroke-width": 2,
      },
    },
  ];
}

/** `#rrggbb` with an opacity. */
function transparent(color: string, opacity: number): string {
  const channel = (start: number) => Number.parseInt(color.slice(start, start + 2), 16);
  return `rgba(${channel(1)}, ${channel(3)}, ${channel(5)}, ${opacity})`;
}

function journeyLayers(
  { journey, journeyColor }: MapStyleState,
  colors: Palette,
): LayerSpecification[] {
  if (!journey) return [];
  const line = (part: string, color: string, extra: number): LayerSpecification => ({
    id: `journey-${part}`,
    type: "line",
    source: "journey",
    // Tiles know only the basic type, also for the several lines of one journey.
    filter: [
      "all",
      ["==", ["geometry-type"], "LineString"],
      ["!=", ["get", "part"], "done"],
      ["!=", ["get", "part"], "ghost"],
    ],
    layout: { "line-join": "round", "line-cap": "round" },
    paint: { "line-color": color, "line-width": byZoom(6, 2 + extra, 13, 5 + extra) },
  });
  return [
    // Ghost baseline route in Scenario Lab Difference view: muted dashed line.
    {
      id: "journey-ghost-casing",
      type: "line",
      source: "journey",
      filter: ["all", ["==", ["geometry-type"], "LineString"], ["==", ["get", "part"], "ghost"]],
      layout: { "line-join": "round" },
      paint: {
        "line-color": colors.halo,
        "line-opacity": 0.75,
        "line-width": byZoom(6, 3.6, 13, 7),
      },
    },
    {
      id: "journey-ghost",
      type: "line",
      source: "journey",
      filter: ["all", ["==", ["geometry-type"], "LineString"], ["==", ["get", "part"], "ghost"]],
      layout: { "line-join": "round" },
      paint: {
        "line-color": colors.rail,
        "line-opacity": 0.85,
        "line-width": byZoom(6, 2, 13, 4),
        "line-dasharray": [2.5, 2],
      },
    },
    // Only drives say what is behind them. A dotted line, so that colour is not the only difference.
    {
      id: "journey-done",
      type: "line",
      source: "journey",
      filter: ["all", ["==", ["geometry-type"], "LineString"], ["==", ["get", "part"], "done"]],
      layout: { "line-join": "round" },
      paint: {
        "line-color": colors.selectCasing,
        "line-width": byZoom(6, 1.6, 13, 3.5),
        "line-dasharray": [1.2, 1.2],
      },
    },
    // Yellow says selected. The colour of the line lies on top and stays as it is.
    ...(journeyColor === null
      ? [line("casing", colors.selectCasing, 2.5), line("line", colors.select, 0)]
      : [
          line("casing", colors.selectCasing, 6),
          line("selected", colors.select, 4),
          line("edge", colors.selectCasing, 1.2),
          line("line", journeyColor, 0),
        ]),
    {
      id: "journey-stop",
      type: "circle",
      source: "journey",
      minzoom: 8,
      filter: ["==", ["geometry-type"], "Point"],
      paint: {
        // A walk ends at the filled circle. The stops of a service carry no such mark.
        "circle-color": [
          "case",
          ["==", ["get", "end"], "destination"],
          colors.selectCasing,
          colors.stationFill,
        ],
        "circle-radius": byZoom(8, 2, 13, 4.5),
        "circle-stroke-color": colors.selectCasing,
        "circle-stroke-width": 1.5,
      },
    },
  ];
}

function pointLayers(state: MapStyleState, colors: Palette): LayerSpecification[] {
  const { visible, selectedId } = state;
  return [
    {
      id: "stop",
      type: "circle",
      source: "mobility",
      "source-layer": "stop",
      minzoom: 11,
      layout: visibility(visible.stops),
      paint: {
        "circle-color": colors.stop,
        "circle-radius": byZoom(11, 1.6, 14, 4),
        "circle-stroke-color": colors.halo,
        "circle-stroke-width": byZoom(11, 0.4, 14, 1.2),
      },
    },
    {
      id: "station",
      type: "circle",
      source: "mobility",
      "source-layer": "station",
      minzoom: nearZoom(state),
      layout: {
        ...visibility(visible.stations),
        "circle-sort-key": ["-", 10, ["get", "rank"]],
      },
      paint: {
        "circle-color": colors.stationFill,
        "circle-stroke-color": colors.rail,
        "circle-radius": [
          "interpolate",
          ["linear"],
          ["zoom"],
          5,
          ["match", ["get", "rank"], 1, 1.6, 0.8],
          8,
          ["match", ["get", "rank"], 1, 3.4, 2, 2.2, 1.3],
          11,
          ["match", ["get", "rank"], 1, 6, 2, 5, 3, 4, 3],
          14,
          ["match", ["get", "rank"], 1, 9, 2, 8, 3, 7, 6],
        ],
        "circle-stroke-width": byZoom(5, 0.8, 11, 1.8, 14, 2.6),
      },
    },
    ...["station", "stop"].map((layer): LayerSpecification => ({
      id: `selected-${layer}`,
      type: "circle",
      source: "mobility",
      "source-layer": layer,
      filter: isSelected(selectedId),
      paint: {
        "circle-color": colors.select,
        "circle-radius": byZoom(6, 6, 14, 11),
        "circle-stroke-color": colors.selectCasing,
        "circle-stroke-width": 2.5,
      },
    })),
  ];
}

const isOrigin: ExpressionSpecification = ["==", ["get", "kind"], "origin"];

/** Colours by `Tone`. Unknown has no fill, so that it cannot be taken for a value. */
function impactLayers({ impact }: MapStyleState, colors: Palette): LayerSpecification[] {
  if (!impact) return [];
  const tones = [
    ...colors.density.flatMap((color, index) => [`level-${index}`, color]),
    ...colors.change.flatMap((color, index) => [`change-${index}`, color]),
  ];
  return [
    {
      id: "impact-point",
      type: "circle",
      source: "impact",
      layout: { "circle-sort-key": ["case", ["get", "selected"], 2, isOrigin, 1, 0] },
      paint: {
        "circle-color": [
          "match",
          ["get", "tone"],
          ...tones,
          colors.land,
        ] as unknown as ExpressionSpecification,
        "circle-radius": [
          "interpolate",
          ["linear"],
          ["zoom"],
          6,
          ["case", isOrigin, 5, 2.5],
          9,
          ["case", isOrigin, 8, 4.5],
          12,
          ["case", isOrigin, 12, 9],
        ],
        "circle-stroke-color": [
          "case",
          ["get", "selected"],
          colors.select,
          ["==", ["get", "tone"], "unknown"],
          colors.textSoft,
          colors.text,
        ],
        "circle-stroke-width": ["case", ["get", "selected"], 4, isOrigin, 1.5, 1],
      },
    },
  ];
}

/** Says in text what the colours say. Marks of a change lie on the point, times above it. */
function impactLabels({ impact }: MapStyleState, colors: Palette): LayerSpecification[] {
  if (!impact) return [];
  return [
    {
      id: "impact-destination-label",
      type: "symbol",
      source: "impact",
      minzoom: 8.5,
      filter: ["!", isOrigin],
      layout: {
        "text-field": ["get", "label"],
        "text-font": SEMIBOLD,
        "text-size": 11,
        "text-anchor": ["case", ["get", "mark"], "center", "bottom"],
        "text-offset": ["case", ["get", "mark"], ["literal", [0, 0]], ["literal", [0, -0.7]]],
        "text-allow-overlap": ["step", ["zoom"], false, 10, true],
      },
      paint: {
        "text-color": [
          "case",
          ["all", ["get", "mark"], ["!=", ["get", "tone"], "unknown"]],
          colors.halo,
          colors.text,
        ],
        "text-halo-color": colors.halo,
        "text-halo-width": ["case", ["get", "mark"], 0, 1.8],
      },
    },
    {
      id: "impact-origin-label",
      type: "symbol",
      source: "impact",
      filter: isOrigin,
      layout: {
        "text-field": ["get", "label"],
        "text-font": SEMIBOLD,
        "text-size": 13,
        "text-variable-anchor": ["left", "right", "top", "bottom"],
        "text-radial-offset": 1,
        "text-justify": "auto",
        "symbol-sort-key": ["case", ["get", "selected"], 0, 1],
      },
      paint: {
        "text-color": colors.text,
        "text-halo-color": colors.halo,
        "text-halo-width": 1.8,
      },
    },
  ];
}

function labelLayers(state: MapStyleState, colors: Palette): LayerSpecification[] {
  const { visible, population } = state;
  const halo = {
    "text-halo-color": colors.halo,
    "text-halo-width": 1.4,
    "text-halo-blur": 0.4,
  };
  const place = (kinds: string[]): FilterSpecification => [
    "in",
    ["get", "place"],
    ["literal", kinds],
  ];
  return [
    {
      id: "neighbour-label",
      type: "symbol",
      source: "neighbours",
      maxzoom: 10,
      layout: {
        ...visibility(visible.names),
        "text-field": ["get", "name"],
        "text-font": MEDIUM,
        "text-size": ["interpolate", ["linear"], ["zoom"], 5, 11, 8, 17],
      },
      paint: { "text-color": colors.abroadText },
    },
    {
      id: "river-label",
      type: "symbol",
      source: "landscape",
      "source-layer": "river",
      minzoom: 9,
      filter: ["<=", ["get", "size"], 7],
      layout: {
        ...visibility(visible.water && visible.names),
        "symbol-placement": "line",
        "symbol-spacing": 420,
        "text-field": ["get", "name"],
        "text-font": WATER,
        "text-size": 11.5,
      },
      paint: { "text-color": colors.waterText, ...halo },
    },
    ...(["road", "street"] as const).map((layer): LayerSpecification => ({
      id: `${layer}-label`,
      type: "symbol",
      source: layer === "road" ? "mobility" : "streets",
      "source-layer": layer,
      ...(layer === "road"
        ? { minzoom: 8, maxzoom: STREET_ZOOM }
        : { minzoom: population ? TOWN_ZOOM : STREET_ZOOM }),
      filter:
        layer === "road"
          ? ["all", ["has", "ref"], ["!", ["get", "ramp"]]]
          : ["all", ["has", "ref"], ["!=", ["get", "kind"], "ramp"]],
      layout: {
        ...visibility(visible.roads && !(layer === "road" && population)),
        "symbol-placement": "line",
        "symbol-spacing": 380,
        "text-rotation-alignment": "viewport",
        // The source writes main road 17 as "H17"; road signs show only the number.
        "text-field": [
          "case",
          ["==", ["slice", ["get", "ref"], 0, 1], "H"],
          ["slice", ["get", "ref"], 1],
          ["get", "ref"],
        ],
        "text-font": SEMIBOLD,
        "text-size": 10.5,
        "text-padding": 12,
      },
      paint: { "text-color": colors.roadText, ...halo, "text-halo-width": 2 },
    })),
    {
      id: "street-name",
      type: "symbol",
      source: "streets",
      "source-layer": "street",
      minzoom: 14.5,
      filter: ["has", "name"],
      layout: {
        ...visibility(visible.roads),
        "symbol-placement": "line",
        "symbol-spacing": 220,
        "text-field": ["get", "name"],
        "text-font": MEDIUM,
        "text-size": ["interpolate", ["linear"], ["zoom"], 14.5, 10, 17, 13],
        "text-padding": 6,
      },
      paint: { "text-color": colors.roadText, ...halo },
    },
    {
      id: "peak-label",
      type: "symbol",
      source: "landscape",
      "source-layer": "place",
      minzoom: 8.5,
      filter: place(["peak", "pass"]),
      layout: {
        ...visibility(visible.names),
        "symbol-sort-key": ["-", 0, ["get", "elevation"]],
        "text-field": ["concat", ["get", "name"], "\n", ["to-string", ["get", "elevation"]]],
        "text-font": MEDIUM,
        "text-size": 10.5,
        "text-line-height": 1.1,
        "text-padding": 14,
      },
      paint: { "text-color": colors.textSoft, ...halo },
    },
    {
      id: "station-label",
      type: "symbol",
      source: "mobility",
      "source-layer": "station",
      minzoom: Math.max(11, nearZoom(state)),
      layout: {
        ...visibility(visible.stations),
        "symbol-sort-key": ["get", "rank"],
        "text-field": ["get", "name"],
        "text-font": MEDIUM,
        "text-size": ["match", ["get", "rank"], 1, 13, 2, 12, 11],
        "text-variable-anchor": ["left", "right", "top", "bottom"],
        "text-radial-offset": 0.9,
        "text-justify": "auto",
      },
      paint: { "text-color": colors.rail, ...halo },
    },
    {
      id: "village-label",
      type: "symbol",
      source: "landscape",
      "source-layer": "place",
      minzoom: 10,
      filter: place(["village", "hamlet"]),
      layout: {
        ...visibility(visible.names),
        "symbol-sort-key": ["match", ["get", "place"], "village", 0, 1],
        "text-field": ["get", "name"],
        "text-font": MEDIUM,
        "text-size": ["match", ["get", "place"], "village", 12.5, 11],
        "text-padding": 6,
      },
      paint: { "text-color": colors.textSoft, ...halo },
    },
    {
      id: "canton-label",
      type: "symbol",
      source: "geography",
      "source-layer": "canton_label",
      maxzoom: 9.5,
      layout: {
        ...visibility(visible.cantons),
        "text-field": ["step", ["zoom"], ["get", "abbreviation"], 7.8, ["get", "name"]],
        "text-font": MEDIUM,
        "text-size": ["interpolate", ["linear"], ["zoom"], 5, 9, 7.7, 14, 9, 16],
        "text-max-width": 7,
        "text-padding": 4,
      },
      paint: { "text-color": colors.cantonText, "text-opacity": 0.75, ...halo },
    },
    {
      id: "lake-label",
      type: "symbol",
      source: "landscape",
      "source-layer": "lake_label",
      filter: [">=", ["get", "area"], ["step", ["zoom"], 60, 7, 25, 8, 5, 9, 1, 10, 0.1, 11, 0]],
      layout: {
        ...visibility(visible.water && visible.names),
        "symbol-sort-key": ["-", 0, ["get", "area"]],
        "text-field": ["get", "name"],
        "text-font": WATER,
        "text-size": [
          "interpolate",
          ["linear"],
          ["zoom"],
          6,
          10,
          12,
          ["case", [">", ["get", "area"], 5], 17, 12],
        ],
        "text-max-width": 6,
      },
      paint: {
        "text-color": colors.waterText,
        "text-halo-color": colors.water,
        "text-halo-width": 1,
      },
    },
    {
      id: "town-label",
      type: "symbol",
      source: "landscape",
      "source-layer": "place",
      filter: place(["city", "town"]),
      layout: {
        ...visibility(visible.names),
        "symbol-sort-key": ["case", ["get", "major"], 0, ["match", ["get", "place"], "city", 1, 2]],
        "text-field": ["get", "name"],
        "text-font": SEMIBOLD,
        "text-size": [
          "interpolate",
          ["linear"],
          ["zoom"],
          5,
          ["case", ["get", "major"], 11.5, 10],
          8,
          ["case", ["get", "major"], 16, ["match", ["get", "place"], "city", 13, 11.5]],
          12,
          ["case", ["get", "major"], 24, ["match", ["get", "place"], "city", 20, 16]],
        ],
        "text-variable-anchor": ["top", "bottom", "left", "right"],
        "text-radial-offset": 0.5,
        "text-justify": "auto",
      },
      paint: { "text-color": colors.text, ...halo, "text-halo-width": 1.8 },
    },
  ];
}

function fallbackLayers(colors: Palette): LayerSpecification[] {
  return [
    {
      id: "fallback-land",
      type: "fill",
      source: "fallback",
      filter: ["==", ["get", "kind"], "canton"],
      paint: { "fill-color": colors.land, "fill-outline-color": colors.border },
    },
    {
      id: "fallback-lake",
      type: "fill",
      source: "fallback",
      filter: ["==", ["get", "kind"], "waterbody"],
      paint: { "fill-color": colors.water },
    },
    {
      id: "fallback-label",
      type: "symbol",
      source: "fallback",
      filter: ["==", ["get", "kind"], "canton"],
      layout: { "text-field": ["get", "name"], "text-font": MEDIUM, "text-size": 12 },
      paint: {
        "text-color": colors.cantonText,
        "text-halo-color": colors.land,
        "text-halo-width": 1.2,
      },
    },
  ];
}
