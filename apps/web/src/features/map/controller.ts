/** Owns the MapLibre instance. React talks to the map only through this class. */
import {
  addProtocol,
  Map as MapLibre,
  ScaleControl,
  setWorkerUrl,
  type MapGeoJSONFeature,
  type MapMouseEvent,
  type Point,
} from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { Protocol } from "pmtiles";
import type { Camera } from "../../app/url";
import type { BBox, Entity, Selection } from "../../domain/contracts";
import type { Tileset } from "../layers/registry";
import { toSelection } from "./pick";
import { buildStyle, PICK_ORDER, type MapStyleState } from "./style";

export const SWITZERLAND: BBox = [5.956, 45.818, 10.492, 47.808];

const MAX_ZOOM = 15;
/**
 * Click tolerance in pixels for lines and points. In the national view the network is so dense that
 * a generous tolerance would make it nearly impossible to click a canton.
 */
const pickRadius = (zoom: number) => (zoom < 9 ? 1 : 5);
const TILESETS: readonly Tileset[] = ["geography", "landscape", "mobility", "relief"];

export type MapEvents = {
  onReady: () => void;
  onSelect: (selection: Selection | null) => void;
  onCamera: (camera: Camera) => void;
  onSourceError: (tileset: Tileset) => void;
};

/** Space taken by panels, so that places are centred in the visible part of the map. */
export type Padding = { top: number; right: number; bottom: number; left: number };

const archives = new Protocol();
setWorkerUrl(new URL(workerUrl, document.baseURI).href);
addProtocol("pmtiles", archives.tile);

export class MapController {
  readonly #map: MapLibre;
  #style: MapStyleState;
  #styleLoaded = false;
  #hovered: { source: string; sourceLayer: string; id: string } | null = null;
  #hoverFrame = 0;

  /** Throws when the browser cannot create a WebGL context. */
  constructor(
    container: HTMLElement,
    style: MapStyleState,
    camera: Camera | undefined,
    padding: Padding,
    events: MapEvents,
  ) {
    this.#style = style;
    this.#map = new MapLibre({
      container,
      style: buildStyle(style),
      ...(camera ?? { bounds: SWITZERLAND, fitBoundsOptions: { padding } }),
      minZoom: 4.5,
      maxZoom: MAX_ZOOM,
      maxBounds: [0.5, 42.8, 16, 50.6],
      attributionControl: false,
      // The hash is written by the app, which also stores layers and selection there.
      hash: false,
    });
    this.#map.addControl(new ScaleControl({ maxWidth: 110, unit: "metric" }), "bottom-right");

    this.#map.on("style.load", () => {
      this.#styleLoaded = true;
      this.#applyStyle();
    });
    this.#map.once("idle", () => {
      events.onReady();
    });
    this.#map.on("click", (event) => {
      events.onSelect(this.#pick(event.point));
    });
    this.#map.on("mousemove", (event) => {
      this.#scheduleHover(event);
    });
    this.#map.on("mouseout", () => {
      this.#setHover(undefined);
    });
    this.#map.on("moveend", () => {
      events.onCamera(this.camera());
    });
    this.#map.on("error", (event) => {
      const { sourceId } = event as { sourceId?: string };
      const tileset = TILESETS.find((name) => name === sourceId);
      if (tileset) events.onSourceError(tileset);
      else console.error(event.error);
    });
  }

  destroy(): void {
    cancelAnimationFrame(this.#hoverFrame);
    this.#map.remove();
  }

  update(style: MapStyleState): void {
    this.#style = style;
    if (this.#styleLoaded) this.#applyStyle();
  }

  /** Drop failed tile sources and request them again. */
  reload(): void {
    // The protocol remembers a failed archive header, so a retry must start from nothing.
    archives.tiles.clear();
    this.#styleLoaded = false;
    this.#map.setStyle(buildStyle(this.#style), { diff: false });
  }

  camera(): Camera {
    const { lng, lat } = this.#map.getCenter();
    return {
      zoom: this.#map.getZoom(),
      center: [lng, lat],
      bearing: this.#map.getBearing(),
      pitch: this.#map.getPitch(),
    };
  }

  zoomBy(delta: number): void {
    this.#map.easeTo({ zoom: this.#map.getZoom() + delta });
  }

  /** Move keyboard focus to the map, where the arrow keys pan and + and - zoom. */
  focus(): void {
    this.#map.getCanvas().focus({ preventScroll: true });
  }

  resetNorth(): void {
    this.#map.easeTo({ bearing: 0, pitch: 0 });
  }

  fitCountry(padding: Padding): void {
    this.#map.fitBounds(SWITZERLAND, { padding, bearing: 0, pitch: 0 });
  }

  show(entity: Entity, padding: Padding): void {
    const [west, south, east, north] = entity.bbox;
    if (west === east && south === north) {
      const zoom = Math.max(this.#map.getZoom(), 13);
      this.#map.flyTo({ center: entity.center, zoom, padding: 0, offset: centreOffset(padding) });
    } else {
      this.#map.fitBounds(entity.bbox, { padding, maxZoom: 13.5 });
    }
  }

  onRotate(listener: (bearing: number, pitch: number) => void): () => void {
    const subscription = this.#map.on("move", () => {
      listener(this.#map.getBearing(), this.#map.getPitch());
    });
    return () => {
      subscription.unsubscribe();
    };
  }

  #applyStyle(): void {
    this.#map.setStyle(buildStyle(this.#style), { diff: true });
  }

  #featuresAt(point: Point): MapGeoJSONFeature[] {
    const layers = PICK_ORDER.filter((id) => this.#map.getLayer(id) !== undefined);
    const radius = pickRadius(this.#map.getZoom());
    const box: [[number, number], [number, number]] = [
      [point.x - radius, point.y - radius],
      [point.x + radius, point.y + radius],
    ];
    // Lines and points get a tolerance; areas must be hit exactly, or borders pick the neighbour.
    const thin = this.#map.queryRenderedFeatures(box, {
      layers: layers.filter((id) => !id.endsWith("-area") && id !== "lake"),
    });
    const areas = this.#map.queryRenderedFeatures(point, {
      layers: layers.filter((id) => id.endsWith("-area") || id === "lake"),
    });
    const rank = (feature: MapGeoJSONFeature) =>
      (PICK_ORDER as readonly string[]).indexOf(feature.layer.id);
    return [...thin, ...areas].sort((a, b) => rank(a) - rank(b));
  }

  #pick(point: Point): Selection | null {
    for (const feature of this.#featuresAt(point)) {
      const selection = toSelection(feature.layer.id, feature.properties);
      if (selection) return selection;
    }
    return null;
  }

  /** At most one hit test per frame, however fast the pointer moves. */
  #scheduleHover(event: MapMouseEvent): void {
    cancelAnimationFrame(this.#hoverFrame);
    this.#hoverFrame = requestAnimationFrame(() => {
      if (!this.#styleLoaded) return;
      this.#setHover(
        this.#featuresAt(event.point).find(
          (feature) => toSelection(feature.layer.id, feature.properties) !== null,
        ),
      );
    });
  }

  #setHover(feature: MapGeoJSONFeature | undefined): void {
    this.#map.getCanvas().style.cursor = feature ? "pointer" : "";
    const id = feature?.id === undefined ? undefined : String(feature.id);
    if (id === this.#hovered?.id) return;
    if (this.#hovered && this.#map.getSource(this.#hovered.source)) {
      this.#map.setFeatureState(this.#hovered, { hover: false });
    }
    this.#hovered =
      feature?.sourceLayer && id
        ? { source: feature.source, sourceLayer: feature.sourceLayer, id }
        : null;
    if (this.#hovered) this.#map.setFeatureState(this.#hovered, { hover: true });
  }
}

function centreOffset(padding: Padding): [number, number] {
  return [(padding.left - padding.right) / 2, (padding.top - padding.bottom) / 2];
}
