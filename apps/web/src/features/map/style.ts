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
import { DENSITY_BREAKS, palettes, type Palette, type Theme } from "./palette";

export type MapStyleState = {
  theme: Theme;
  visible: Record<LayerId, boolean>;
  opacity: Opacities;
  selectedId: string | null;
  /** Vector tiles are unavailable; draw the simplified cantons instead. */
  fallback: boolean;
  /** The way and the stops of the selected journey. */
  journey: FeatureCollection | null;
};

/** Vehicles are drawn below the first label, so that names stay readable. */
export const FIRST_LABEL = "neighbour-label";

const MEDIUM = ["Atlas Medium"];
const SEMIBOLD = ["Atlas SemiBold"];
const WATER = ["Atlas Water"];

const RELIEF_TILES =
  "https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissalti3d-reliefschattierung/default/current/3857/{z}/{x}/{y}.png";

/** Layers that answer clicks, in the order they win when several lie under the pointer. */
export const PICK_ORDER = [
  "station",
  "stop",
  "rail",
  "tram",
  "road",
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
      ...selectionLayers(state, colors),
      ...journeyLayers(state, colors),
      ...pointLayers(state, colors),
      ...labelLayers(state, colors),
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
  if (state.journey) result.journey = { type: "geojson", data: state.journey };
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

function landLayers({ visible, opacity }: MapStyleState, colors: Palette): LayerSpecification[] {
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

function borderLayers({ visible }: MapStyleState, colors: Palette): LayerSpecification[] {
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
      minzoom: 8.5,
      layout: visibility(visible.municipalities),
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

/** Lines step back while vehicles move on them. */
const networkOpacity = (vehicles: boolean) => (vehicles ? 0.55 : 1);

const NARROW: ExpressionSpecification = ["!=", ["get", "gauge"], "1435 mm"];
const IN_TUNNEL: ExpressionSpecification = ["case", ["get", "tunnel"], 0.35, 1];

function networkLayers({ visible }: MapStyleState, colors: Palette): LayerSpecification[] {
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
      layout: { ...visibility(visible.roads), "line-join": "round", "line-cap": "round" },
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
      filter: ["all", major, ["!", ["get", "tunnel"]]],
      layout: { ...visibility(visible.roads), "line-join": "round", "line-cap": "round" },
      paint: { "line-color": colors.roadCore, "line-width": byZoom(8, 0.8, 9, 1.4, 13, 5.5) },
    },
    {
      id: "tram",
      type: "line",
      source: "mobility",
      "source-layer": "rail",
      minzoom: 9.5,
      filter: ["!=", ["get", "network"], "rail"],
      layout: { ...visibility(visible.tram), "line-join": "round" },
      paint: {
        "line-color": colors.tram,
        "line-opacity": networkOpacity(visible.trams),
        "line-width": byZoom(9.5, 0.7, 13, 2),
      },
    },
    {
      id: "rail-casing",
      type: "line",
      source: "mobility",
      "source-layer": "rail",
      minzoom: 8,
      filter: ["==", ["get", "network"], "rail"],
      layout: { ...visibility(visible.rail), "line-join": "round" },
      paint: { "line-color": colors.halo, "line-width": byZoom(8, 2.6, 13, 6.5) },
    },
    {
      id: "rail",
      type: "line",
      source: "mobility",
      "source-layer": "rail",
      filter: ["==", ["get", "network"], "rail"],
      layout: { ...visibility(visible.rail), "line-join": "round", "line-cap": "round" },
      paint: {
        "line-color": colors.rail,
        "line-opacity": networkOpacity(visible.trains),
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

function selectionLayers({ selectedId }: MapStyleState, colors: Palette): LayerSpecification[] {
  const id = selectedId ?? "";
  const outline = (
    name: string,
    source: string,
    sourceLayer: string,
    filter: FilterSpecification,
    width: [number, number],
  ): LayerSpecification[] =>
    (["casing", "line"] as const).map((part) => ({
      id: `selected-${name}-${part}`,
      type: "line",
      source,
      "source-layer": sourceLayer,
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
    paint: { "fill-color": colors.select, "fill-opacity": 0.16, "fill-antialias": false },
  });
  const route: FilterSpecification = [
    "in",
    `;${id.startsWith("road:") ? id.slice(5) : "-"};`,
    ["get", "refs"],
  ];
  return [
    area("canton", "canton"),
    area("municipality", "municipality"),
    ...outline("country", "geography", "country", isSelected(selectedId), [2, 3]),
    ...outline("canton", "geography", "canton", isSelected(selectedId), [2, 3]),
    ...outline("municipality", "geography", "municipality", isSelected(selectedId), [2, 3]),
    ...outline("lake", "landscape", "lake", isSelected(selectedId), [2, 3]),
    ...outline("road", "mobility", "road", route, [2, 6]),
    ...outline("rail", "mobility", "rail", isSelected(selectedId), [3, 6]),
  ];
}

function journeyLayers({ journey }: MapStyleState, colors: Palette): LayerSpecification[] {
  if (!journey) return [];
  const line = (part: string, color: string, extra: number): LayerSpecification => ({
    id: `journey-${part}`,
    type: "line",
    source: "journey",
    // Tiles know only the basic type, also for the several lines of one journey.
    filter: ["==", ["geometry-type"], "LineString"],
    layout: { "line-join": "round", "line-cap": "round" },
    paint: { "line-color": color, "line-width": byZoom(6, 2 + extra, 13, 5 + extra) },
  });
  return [
    line("casing", colors.selectCasing, 2.5),
    line("line", colors.select, 0),
    {
      id: "journey-stop",
      type: "circle",
      source: "journey",
      minzoom: 8,
      filter: ["==", ["geometry-type"], "Point"],
      paint: {
        "circle-color": colors.stationFill,
        "circle-radius": byZoom(8, 2, 13, 4.5),
        "circle-stroke-color": colors.selectCasing,
        "circle-stroke-width": 1.5,
      },
    },
  ];
}

function pointLayers(
  { visible, selectedId }: MapStyleState,
  colors: Palette,
): LayerSpecification[] {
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

function labelLayers({ visible }: MapStyleState, colors: Palette): LayerSpecification[] {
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
    {
      id: "road-label",
      type: "symbol",
      source: "mobility",
      "source-layer": "road",
      minzoom: 8,
      filter: ["all", ["has", "ref"], ["!", ["get", "ramp"]]],
      layout: {
        ...visibility(visible.roads),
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
      minzoom: 11,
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
