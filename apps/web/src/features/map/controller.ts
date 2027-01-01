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
import type { BuildingStage, Window } from "../buildings/model";
import type { BuildingLayer } from "../buildings/rendering/BuildingLayer";
import type { Encoding } from "../mobility/encoding";
import type { Place, Snapshot } from "../mobility/engine/evaluate";
import type { CommuneStage } from "../population/model";
import type { SelectedVehicle, ShownSnapshot, TripRef, VehicleStage } from "../mobility/playback";
import { degrees } from "../mobility/rendering/route";
import { VehicleLayer } from "../mobility/rendering/VehicleLayer";
import type { Frame } from "../roads/engine/fleet";
import type { RoadClasses, RoadStage } from "../roads/model";
import { CrowdLayer } from "../roads/rendering/CrowdLayer";
import type { WalkerStage } from "../walking/model";
import { toSelection } from "./pick";
import {
  ABOVE_BUILDINGS,
  buildStyle,
  FIRST_LABEL,
  PICK_ORDER,
  STREET_LAYERS,
  type MapStyleState,
} from "./style";

export const SWITZERLAND: BBox = [5.956, 45.818, 10.492, 47.808];

const MAX_ZOOM = 17.5;
/**
 * Click tolerance in pixels for lines and points. In the national view the network is so dense that
 * a generous tolerance would make it nearly impossible to click a canton.
 */
const pickRadius = (zoom: number) => (zoom < 9 ? 1 : 5);
/** Vehicles are small and move, so they get a little more. */
const vehicleReach = (zoom: number) => (zoom < 9 ? 5 : 12);
const TILE_PIXELS = 512;
const EARTH_M = 40_075_017;
const TILESETS: readonly Tileset[] = [
  "geography",
  "landscape",
  "mobility",
  "streets",
  "roads",
  "relief",
];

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

/** Number of the nearest fictional resident on foot. */
export type WalkerPicker = (x: number, y: number, reach: number) => number | null;

/** Driver of the nearest simulated car. */
export type CarPicker = (x: number, y: number, reach: number) => number | null;

/** Space taken by panels, so that places are centred in the visible part of the map. */
export type Padding = { top: number; right: number; bottom: number; left: number };

const archives = new Protocol();
setWorkerUrl(new URL(workerUrl, document.baseURI).href);
addProtocol("pmtiles", archives.tile);

export class MapController
  implements VehicleStage, CommuneStage, WalkerStage, RoadStage, BuildingStage
{
  readonly #map: MapLibre;
  #style: MapStyleState;
  #styleLoaded = false;
  #hovered: { source: string; sourceLayer: string; id: string } | null = null;
  #hoverFrame = 0;
  readonly #vehicles: VehicleLayer;
  #pickVehicle: VehiclePicker = () => null;
  readonly #walkers: VehicleLayer;
  #pickWalker: WalkerPicker = () => null;
  /** The selected car. All others are in the crowd. */
  readonly #car: VehicleLayer;
  readonly #crowd: CrowdLayer;
  #pickCar: CarPicker = () => null;
  /** Use of the roads that the map should show, and what it has been told, as one number each. */
  #uses: RoadClasses | null = null;
  readonly #paintedRoads = new Map<number, number>();
  /** Colour class per commune that the map should show, and the ones it has been told. */
  #classes: ReadonlyMap<string, number> | null = null;
  readonly #painted = new Map<string, number>();
  #followOffset: [number, number] = [0, 0];
  #buildings: BuildingLayer | null = null;

  /** Throws when the browser cannot create a WebGL context. */
  constructor(
    container: HTMLElement,
    style: MapStyleState,
    camera: Camera | undefined,
    padding: Padding,
    events: MapEvents,
  ) {
    this.#style = style;
    this.#vehicles = new VehicleLayer("vehicles", style.theme);
    this.#walkers = new VehicleLayer("walkers", style.theme);
    this.#car = new VehicleLayer("car", style.theme);
    this.#crowd = new CrowdLayer(style.theme);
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
      // A fresh style has forgotten the state of all features.
      this.#painted.clear();
      this.#paintedRoads.clear();
      this.#applyStyle();
      this.#paintCommunes();
      this.#paintUses();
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
    this.#styleLoaded = false;
    this.#map.remove();
  }

  update(style: MapStyleState): void {
    this.#style = style;
    this.#vehicles.setTheme(style.theme);
    this.#walkers.setTheme(style.theme);
    this.#car.setTheme(style.theme);
    this.#crowd.setTheme(style.theme);
    if (!this.#styleLoaded) return;
    this.#applyStyle();
    // The source of the roads comes and goes with their view, and takes its states along.
    if (style.roads === null) this.#paintedRoads.clear();
    else this.#paintUses();
  }

  // --- fictional population -------------------------------------------------------------------

  colourCommunes(classes: ReadonlyMap<string, number> | null): void {
    this.#classes = classes;
    if (this.#styleLoaded) this.#paintCommunes();
  }

  /** Most communes keep their class from one minute to the next, so only changes are sent. */
  #paintCommunes(): void {
    const wanted = this.#classes;
    if (!this.#map.getSource("geography")) return;
    const target = { source: "geography", sourceLayer: "municipality" };
    if (!wanted) {
      for (const id of this.#painted.keys()) {
        this.#map.removeFeatureState({ ...target, id }, "population");
      }
      this.#painted.clear();
      return;
    }
    for (const [id, value] of wanted) {
      if (this.#painted.get(id) === value) continue;
      this.#painted.set(id, value);
      this.#map.setFeatureState({ ...target, id }, { population: value });
    }
  }

  // --- buildings ------------------------------------------------------------------------------

  /** Everything else about buildings is up to their model. Here they only get a place in the map. */
  showBuildings(layer: BuildingLayer | null): void {
    if (this.#buildings && this.#styleLoaded && this.#map.getLayer(this.#buildings.id)) {
      this.#map.removeLayer(this.#buildings.id);
    }
    this.#buildings = layer;
    for (const moving of [this.#crowd, this.#car, this.#vehicles, this.#walkers]) {
      moving.setCover(layer);
    }
    if (this.#styleLoaded) this.#placeBuildings();
  }

  #placeBuildings(): void {
    if (!this.#buildings) return;
    const { id } = this.#buildings;
    if (!this.#map.getLayer(id)) this.#map.addLayer(this.#buildings, ABOVE_BUILDINGS);
    const order = this.#map.getLayersOrder();
    // An update of the style can put lines of the ground above them.
    if (order[order.indexOf(id) + 1] !== ABOVE_BUILDINGS) this.#map.moveLayer(id, ABOVE_BUILDINGS);
  }

  window(): Window {
    const { clientWidth: width, clientHeight: height } = this.#map.getContainer();
    const at = (x: number, y: number): [number, number] => {
      const { lng, lat } = this.#map.unproject([x, y]);
      const place = mercator(lng, lat);
      return [place.x, place.y];
    };
    const { lng, lat } = this.#map.getCenter();
    const centre = mercator(lng, lat);
    return {
      zoom: this.#map.getZoom(),
      centre: [centre.x, centre.y],
      corners: [at(0, 0), at(width, 0), at(width, height), at(0, height)],
      pixel: 1 / (TILE_PIXELS * 2 ** this.#map.getZoom()),
      halfDiagonal: Math.hypot(width, height) / 2,
    };
  }

  onWindow(listener: (moving: boolean) => void): () => void {
    const subscriptions = [
      this.#map.on("move", () => {
        listener(true);
      }),
      this.#map.on("moveend", () => {
        listener(false);
      }),
      this.#map.on("resize", () => {
        listener(false);
      }),
    ];
    return () => {
      for (const subscription of subscriptions) subscription.unsubscribe();
    };
  }

  /** Only the angle changes. Place, zoom and bearing stay. */
  tilt(pitch: number): void {
    this.#map.easeTo({ pitch, duration: 600 });
  }

  // --- simulated cars -------------------------------------------------------------------------

  onPickCar(picker: CarPicker): void {
    this.#pickCar = picker;
  }

  drawCrowd(frame: Frame | null, now: number): void {
    this.#crowd.update(frame, now);
  }

  drawCar(place: Place | null): void {
    this.#car.update([], place && { mode: "car", place });
  }

  paintRoads(classes: RoadClasses | null): void {
    this.#uses = classes;
    if (this.#styleLoaded) this.#paintUses();
  }

  /** Most roads keep their class from one hour to the next, so only changes are sent. */
  #paintUses(): void {
    if (!this.#map.getSource("roads")) return;
    const target = { source: "roads", sourceLayer: "car_road" };
    const wanted = new Map<number, number>();
    if (this.#uses) {
      const { segment, forward, backward } = this.#uses;
      segment.forEach((id, row) => {
        wanted.set(id, (forward[row] ?? 0) * 8 + (backward[row] ?? 0));
      });
    }
    for (const id of this.#paintedRoads.keys()) {
      if (wanted.has(id)) continue;
      this.#paintedRoads.delete(id);
      this.#map.setFeatureState({ ...target, id }, { forward: 0, backward: 0 });
    }
    for (const [id, code] of wanted) {
      if (this.#paintedRoads.get(id) === code) continue;
      this.#paintedRoads.set(id, code);
      this.#map.setFeatureState({ ...target, id }, { forward: code >> 3, backward: code & 7 });
    }
  }

  // --- vehicles -------------------------------------------------------------------------------

  onPickVehicle(picker: VehiclePicker): void {
    this.#pickVehicle = picker;
  }

  /** What the colours of vehicles mean. Takes effect at once, also while the playback is paused. */
  encode(encoding: Encoding): void {
    this.#vehicles.setEncoding(encoding);
  }

  draw(snapshots: readonly ShownSnapshot[], selected: SelectedVehicle | null): void {
    this.#vehicles.update(snapshots, selected);
  }

  onPickWalker(picker: WalkerPicker): void {
    this.#pickWalker = picker;
  }

  drawWalkers(snapshots: readonly Snapshot[], selected: Place | null): void {
    this.#walkers.update(
      snapshots.map((snapshot) => ({ mode: "walker", snapshot })),
      selected && { mode: "walker", place: selected },
    );
  }

  zoom(): number {
    return this.#map.getZoom();
  }

  /** The part of the country in view. */
  bounds(): BBox {
    const box = this.#map.getBounds();
    return [box.getWest(), box.getSouth(), box.getEast(), box.getNorth()];
  }

  metresPerPixel(): number {
    const world = TILE_PIXELS * 2 ** this.#map.getZoom();
    return (EARTH_M * Math.cos((this.#map.getCenter().lat * Math.PI) / 180)) / world;
  }

  /** Space to leave free around a followed vehicle or resident. */
  setFollowPadding(padding: Padding): void {
    this.#followOffset = centreOffset(padding);
  }

  /** Keep a moving point in the middle of the part of the map that panels leave free. */
  follow(place: Place): void {
    // Let a zoom finish first. Moving the camera now would cancel it.
    if (this.#map.isMoving()) return;
    this.#map.easeTo(
      { center: degrees(place.x, place.y), offset: this.#followOffset, duration: 0 },
      { following: true },
    );
  }

  /** Get close to a moving point before following it. */
  approach(place: Place, zoom: number): void {
    this.#map.easeTo(
      {
        center: degrees(place.x, place.y),
        zoom: Math.max(zoom, this.#map.getZoom()),
        offset: this.#followOffset,
        duration: 700,
      },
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

  showPlace(center: [number, number], zoom: number, padding: Padding): void {
    this.#map.flyTo({ center, zoom, padding: 0, offset: centreOffset(padding) });
  }

  showArea(bounds: BBox, padding: Padding, maxZoom = 13.5): void {
    this.#map.fitBounds(bounds, { padding, maxZoom });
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
    // What moves is code, not data, so it cannot be part of the style. These layers are the only ones
    // added by hand. They are missing after a fresh style and stay when a style is updated.
    for (const layer of [this.#crowd, this.#car, this.#vehicles, this.#walkers]) {
      if (!this.#map.getLayer(layer.id)) this.#map.addLayer(layer, FIRST_LABEL);
    }
    this.#placeBuildings();
    const { signs } = this.#vehicles;
    if (!this.#map.getLayer(signs.id)) this.#map.addLayer(signs);
    // An update puts the layers it adds on top of everything.
    if (this.#map.getLayersOrder().at(-1) !== signs.id) this.#map.moveLayer(signs.id);
  }

  #featuresAt(point: Point): MapGeoJSONFeature[] {
    // Over the population, a click asks about a commune. Streets would always be in the way.
    const streets = this.#style.population === null;
    const layers = PICK_ORDER.filter(
      (id) => this.#map.getLayer(id) !== undefined && (streets || !STREET_LAYERS.has(id)),
    );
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

  /** The directions of a road lie a few pixels apart, so the usual tolerance would hit both. */
  #roadAt({ x, y }: Point): MapGeoJSONFeature | undefined {
    const layers = ["car-road-forward", "car-road-backward"];
    for (let radius = 0; radius <= pickRadius(this.#map.getZoom()); radius++) {
      const [feature] = this.#map.queryRenderedFeatures(
        [
          [x - radius, y - radius],
          [x + radius, y + radius],
        ],
        { layers },
      );
      if (feature) return feature;
    }
    return undefined;
  }

  #vehicleAt(point: Point): ReturnType<VehiclePicker> {
    const { visible } = this.#style;
    if (!SERVICE_LAYERS.some(([layer]) => visible[layer])) return null;
    const signed = this.#vehicles.signAt(point.x, point.y);
    // A sign is larger than its vehicle and often covers a station. It then gives way, like a
    // vehicle that stands there. The vehicle itself can still be clicked.
    if (signed) return { ...signed, standing: true };
    return this.#pickVehicle(...this.#target(point));
  }

  #walkerAt(point: Point): number | null {
    return this.#pickWalker(...this.#target(point));
  }

  /** A point on the screen in the units of moving things, with the distance a click may miss by. */
  #target(point: Point): [x: number, y: number, reach: number] {
    const { lng, lat } = this.#map.unproject(point);
    const { x, y } = mercator(lng, lat);
    const zoom = this.#map.getZoom();
    return [x - ORIGIN.x, y - ORIGIN.y, vehicleReach(zoom) / (TILE_PIXELS * 2 ** zoom)];
  }

  #pick(point: Point): Selection | null {
    const person = this.#walkerAt(point);
    if (person !== null) return { kind: "person", person };
    const car = this.#pickCar(...this.#target(point));
    if (car !== null) return { kind: "car", driver: car };
    const vehicle = this.#vehicleAt(point);
    const features = this.#featuresAt(point);
    // A vehicle standing at a station covers it. The station lists the vehicle, not the reverse.
    const atStop = features.some(({ layer }) => layer.id === "station" || layer.id === "stop");
    // Whoever analyses a station asks about it, not about the train that happens to pass.
    const analysed = features.find(({ layer }) => layer.id === "impact-point");
    if (analysed) return toSelection(analysed.layer.id, analysed.properties, analysed.id);
    if (vehicle && !(vehicle.standing && atStop)) {
      const { mode, trip, day } = vehicle;
      return { kind: "trip", mode, trip, day };
    }
    for (const found of features) {
      const feature = found.source === "roads" ? (this.#roadAt(point) ?? found) : found;
      const selection = toSelection(feature.layer.id, feature.properties, feature.id);
      if (selection) return selection;
    }
    return null;
  }

  /** At most one hit test per frame, however fast the pointer moves. */
  #scheduleHover(event: MapMouseEvent): void {
    cancelAnimationFrame(this.#hoverFrame);
    this.#hoverFrame = requestAnimationFrame(() => {
      if (!this.#styleLoaded) return;
      if (
        this.#walkerAt(event.point) !== null ||
        this.#pickCar(...this.#target(event.point)) !== null ||
        this.#vehicleAt(event.point)
      ) {
        this.#setHover(undefined);
        this.#map.getCanvas().style.cursor = "pointer";
        return;
      }
      this.#setHover(
        this.#featuresAt(event.point).find(
          (feature) => toSelection(feature.layer.id, feature.properties, feature.id) !== null,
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
