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
import { SERVICE_LAYERS, type Tileset } from "../layers/registry";
import { mercator, ORIGIN } from "../mobility/data/timetable";
import type { Place } from "../mobility/engine/evaluate";
import type { SelectedVehicle, ShownSnapshot, TripRef, VehicleStage } from "../mobility/playback";
import { degrees } from "../mobility/rendering/route";
import { VehicleLayer } from "../mobility/rendering/VehicleLayer";
import { toSelection } from "./pick";
import { buildStyle, FIRST_LABEL, PICK_ORDER, type MapStyleState } from "./style";

export const SWITZERLAND: BBox = [5.956, 45.818, 10.492, 47.808];

const MAX_ZOOM = 15;
/**
 * Click tolerance in pixels for lines and points. In the national view the network is so dense that
 * a generous tolerance would make it nearly impossible to click a canton.
 */
const pickRadius = (zoom: number) => (zoom < 9 ? 1 : 5);
/** Vehicles are small and move, so they get a little more. */
const vehicleReach = (zoom: number) => (zoom < 9 ? 5 : 12);
const TILE_PIXELS = 512;
const EARTH_M = 40_075_017;
const TILESETS: readonly Tileset[] = ["geography", "landscape", "mobility", "relief"];

export type MapEvents = {
  onReady: () => void;
  onSelect: (selection: Selection | null) => void;
  onCamera: (camera: Camera) => void;
  onSourceError: (tileset: Tileset) => void;
  /** The visitor moved the map while it followed a vehicle. */
  onFollowEnd: () => void;
};

export type VehiclePicker = (
  x: number,
  y: number,
  reach: number,
) => (TripRef & { standing: boolean }) | null;

/** Space taken by panels, so that places are centred in the visible part of the map. */
export type Padding = { top: number; right: number; bottom: number; left: number };

const archives = new Protocol();
setWorkerUrl(new URL(workerUrl, document.baseURI).href);
addProtocol("pmtiles", archives.tile);

export class MapController implements VehicleStage {
  readonly #map: MapLibre;
  #style: MapStyleState;
  #styleLoaded = false;
  #hovered: { source: string; sourceLayer: string; id: string } | null = null;
  #hoverFrame = 0;
  readonly #vehicles: VehicleLayer;
  #pickVehicle: VehiclePicker = () => null;
  #followOffset: [number, number] = [0, 0];

  /** Throws when the browser cannot create a WebGL context. */
  constructor(
    container: HTMLElement,
    style: MapStyleState,
    camera: Camera | undefined,
    padding: Padding,
    events: MapEvents,
  ) {
    this.#style = style;
    this.#vehicles = new VehicleLayer(style.theme);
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
    let before = this.camera();
    this.#map.on("movestart", (event) => {
      if (!("following" in event)) before = this.camera();
    });
    this.#map.on("moveend", (event) => {
      if ("following" in event) return;
      const after = this.camera();
      // Zooming and turning keep the vehicle in view. Moving away, also by keyboard, means goodbye.
      const [from, to] = [this.#map.project(before.center), this.#map.project(after.center)];
      if (after.zoom === before.zoom && from.dist(to) > 2) events.onFollowEnd();
      events.onCamera(after);
    });
    this.#map.on("dragstart", () => {
      events.onFollowEnd();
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
    this.#vehicles.setTheme(style.theme);
    if (this.#styleLoaded) this.#applyStyle();
  }

  // --- vehicles -------------------------------------------------------------------------------

  onPickVehicle(picker: VehiclePicker): void {
    this.#pickVehicle = picker;
  }

  draw(snapshots: readonly ShownSnapshot[], selected: SelectedVehicle | null): void {
    this.#vehicles.update(snapshots, selected);
  }

  metresPerPixel(): number {
    const world = TILE_PIXELS * 2 ** this.#map.getZoom();
    return (EARTH_M * Math.cos((this.#map.getCenter().lat * Math.PI) / 180)) / world;
  }

  /** Space to leave free around a followed vehicle. */
  setFollowPadding(padding: Padding): void {
    this.#followOffset = centreOffset(padding);
  }

  /** Keep a vehicle in the middle of the part of the map that panels leave free. */
  follow(place: Place): void {
    // Let a zoom finish first. Moving the camera now would cancel it.
    if (this.#map.isMoving()) return;
    this.#map.easeTo(
      { center: degrees(place.x, place.y), offset: this.#followOffset, duration: 0 },
      { following: true },
    );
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
      this.showArea(entity.bbox, padding);
    }
  }

  showArea(bounds: BBox, padding: Padding): void {
    this.#map.fitBounds(bounds, { padding, maxZoom: 13.5 });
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
    // The vehicles are code, not data, so they cannot be part of the style. This is the one layer
    // added by hand. It is missing after a fresh style and stays in place when a style is updated.
    if (!this.#map.getLayer(this.#vehicles.id)) this.#map.addLayer(this.#vehicles, FIRST_LABEL);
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

  #vehicleAt(point: Point): ReturnType<VehiclePicker> {
    const { visible } = this.#style;
    if (!SERVICE_LAYERS.some(([layer]) => visible[layer])) return null;
    const { lng, lat } = this.#map.unproject(point);
    const { x, y } = mercator(lng, lat);
    const zoom = this.#map.getZoom();
    const reach = vehicleReach(zoom) / (TILE_PIXELS * 2 ** zoom);
    return this.#pickVehicle(x - ORIGIN.x, y - ORIGIN.y, reach);
  }

  #pick(point: Point): Selection | null {
    const vehicle = this.#vehicleAt(point);
    const features = this.#featuresAt(point);
    // A vehicle standing at a station covers it. The station lists the vehicle, not the reverse.
    const atStop = features.some(({ layer }) => layer.id === "station" || layer.id === "stop");
    if (vehicle && !(vehicle.standing && atStop)) {
      const { mode, trip, day } = vehicle;
      return { kind: "trip", mode, trip, day };
    }
    for (const feature of features) {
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
      if (this.#vehicleAt(event.point)) {
        this.#setHover(undefined);
        this.#map.getCanvas().style.cursor = "pointer";
        return;
      }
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
