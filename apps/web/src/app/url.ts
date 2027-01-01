/**
 * Shareable view state in the URL hash:
 * `#map=8.2/46.95/7.44&sel=canton:2&layers=rail,water&color=mode&t=2027-01-13T07:42&population=present`
 * or `roads=jams` instead of the population. `quality=high` belongs to the layer `buildings`.
 */
import { ACTIVITIES, TRANSIT_MODES, type TransitMode } from "../domain/contracts";
import { DEFAULT_QUALITY, isQuality, type Quality } from "../features/buildings/quality";
import { DEFAULT_COLOR_MODE, isColorMode, type ColorMode } from "../features/mobility/encoding";
import { isMeasure } from "../features/population/measures";
import {
  defaultPopulation,
  defaultRoads,
  type FlowChoice,
  type PopulationState,
  type RoadsState,
} from "./state";
import { defaultVisibility, isLayerId, LAYER_IDS, type LayerId } from "../features/layers/registry";

export type Camera = {
  zoom: number;
  center: [lon: number, lat: number];
  bearing: number;
  pitch: number;
};

/** Rows of the timetable change with every edition, so a link names the edition it belongs to. */
export type LinkedTrip = { edition: string; mode: TransitMode; trip: number; day: number };

/** The same holds for the records of a build of the population. */
export type LinkedPerson = { build: string; person: number };

/** Drivers and directed edges are only valid for one build of the cars. */
export type LinkedCar = { build: string; driver: number };
export type LinkedRoad = { build: string; edge: number };

export type UrlState = {
  camera?: Camera;
  selectedId?: string;
  trip?: LinkedTrip;
  person?: LinkedPerson;
  car?: LinkedCar;
  road?: LinkedRoad;
  /** Present only when the link shows the fictional population. */
  population?: PopulationState;
  /** Present only when the link shows simulated cars. */
  roads?: RoadsState;
  /** Local date and time of a paused playback. */
  time?: string;
  visible?: Record<LayerId, boolean>;
  colorBy?: ColorMode;
  quality?: Quality;
};

const inRange = (value: number, min: number, max: number) => value >= min && value <= max;

export function parseHash(hash: string): UrlState {
  const parameters = new URLSearchParams(hash.replace(/^#/, ""));
  const state: UrlState = {};

  const camera = parseCamera(parameters.get("map"));
  if (camera) state.camera = camera;

  const selected = parameters.get("sel");
  const trip = parseTrip(selected);
  const person = parsePerson(selected);
  if (trip) state.trip = trip;
  else if (person) state.person = person;
  else if (selected && !/^(trip|person|car|carroad):/.test(selected)) state.selectedId = selected;
  const car = parseNumbered("car", selected);
  if (car) state.car = { build: car.build, driver: car.number };
  const road = parseNumbered("carroad", selected);
  if (road) state.road = { build: road.build, edge: road.number };

  const population = parsePopulation(parameters.get("population"));
  if (population) state.population = population;

  const roads = parseRoads(parameters.get("roads"));
  if (roads) state.roads = roads;

  const time = parameters.get("t");
  if (time !== null && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z?$/.test(time)) state.time = time;

  const listed = parameters.get("layers");
  if (listed !== null) {
    const on = new Set(listed.split(",").filter(isLayerId));
    state.visible = Object.fromEntries(LAYER_IDS.map((id) => [id, on.has(id)])) as Record<
      LayerId,
      boolean
    >;
  }
  const color = parameters.get("color");
  if (color !== null && isColorMode(color)) state.colorBy = color;
  const quality = parameters.get("quality");
  if (quality !== null && isQuality(quality)) state.quality = quality;
  return state;
}

function parseTrip(value: string | null): LinkedTrip | undefined {
  const [, edition, name, trip, day] =
    /^trip:(\w+)\/([a-z]+)\/(\d+)\/(\d+)$/.exec(value ?? "") ?? [];
  const mode = TRANSIT_MODES.find((candidate) => candidate === name);
  return edition && mode ? { edition, mode, trip: Number(trip), day: Number(day) } : undefined;
}

function parsePerson(value: string | null): LinkedPerson | undefined {
  const [, build, person] = /^person:(\w+)\/(\d+)$/.exec(value ?? "") ?? [];
  return build && person ? { build, person: Number(person) } : undefined;
}

function parseNumbered(kind: string, value: string | null) {
  const [, name, build, number] = /^([a-z]+):(\w+)\/(\d+)$/.exec(value ?? "") ?? [];
  return name === kind && build && number ? { build, number: Number(number) } : undefined;
}

/** `jams` or `free`, then whatever differs from the start. */
function parseRoads(value: string | null): RoadsState | undefined {
  const [run, ...changes] = (value ?? "").split(",");
  if (run !== "free" && run !== "jams") return undefined;
  return {
    open: true,
    run,
    measure: changes.includes("plain") ? null : changes.includes("wait") ? "wait" : "use",
    cars: !changes.includes("nocars"),
    vehicles: changes.includes("vehicles"),
    walkers: changes.includes("walkers"),
  };
}

function formatRoads(roads: RoadsState): string {
  const changes = [
    ...(roads.measure === "use" ? [] : [roads.measure ?? "plain"]),
    ...(roads.cars ? [] : ["nocars"]),
    ...(["vehicles", "walkers"] as const).filter((key) => roads[key] !== defaultRoads[key]),
  ];
  return [roads.run, ...changes].join(",");
}

const isFlow = (value: string): value is FlowChoice =>
  value === "none" || value === "all" || (value !== "home" && ACTIVITIES.some((a) => a === value));

/** `present`, or `work,leisure,vehicles`: measure, purpose of the trips, then what moves. */
function parsePopulation(value: string | null): PopulationState | undefined {
  const [measure = "", flows = defaultPopulation.flows, ...moving] = (value ?? "").split(",");
  if (!isMeasure(measure)) return undefined;
  return {
    open: true,
    measure,
    flows: isFlow(flows) ? flows : defaultPopulation.flows,
    vehicles: moving.includes("vehicles"),
    walkers: !moving.includes("nowalkers"),
  };
}

function formatPopulation({ measure, flows, vehicles, walkers }: PopulationState): string {
  const moving = [...(vehicles ? ["vehicles"] : []), ...(walkers ? [] : ["nowalkers"])];
  if (moving.length > 0) return [measure, flows, ...moving].join(",");
  return flows === defaultPopulation.flows ? measure : `${measure},${flows}`;
}

function parseCamera(value: string | null): Camera | undefined {
  if (value === null) return undefined;
  const parts = value.split("/").map(Number);
  const [zoom = NaN, lat = NaN, lon = NaN, bearing = 0, pitch = 0] = parts;
  const valid =
    inRange(zoom, 0, 22) &&
    inRange(lat, -85, 85) &&
    inRange(lon, -180, 180) &&
    inRange(bearing, -180, 180) &&
    inRange(pitch, 0, 85);
  return valid ? { zoom, center: [lon, lat], bearing, pitch } : undefined;
}

export function formatHash(state: UrlState): string {
  const { camera, selectedId, trip, person, car, road, time, visible, colorBy, quality } = state;
  const { population, roads } = state;
  const parts: string[] = [];
  if (camera) {
    const { zoom, center, bearing, pitch } = camera;
    const view = [zoom.toFixed(2), center[1].toFixed(4), center[0].toFixed(4)];
    if (bearing !== 0 || pitch !== 0) view.push(bearing.toFixed(0), pitch.toFixed(0));
    parts.push(`map=${view.join("/")}`);
  }
  if (selectedId) parts.push(`sel=${encodeURIComponent(selectedId).replaceAll("%3A", ":")}`);
  if (trip) parts.push(`sel=trip:${trip.edition}/${trip.mode}/${trip.trip}/${trip.day}`);
  if (person) parts.push(`sel=person:${person.build}/${person.person}`);
  if (car) parts.push(`sel=car:${car.build}/${car.driver}`);
  if (road) parts.push(`sel=carroad:${road.build}/${road.edge}`);
  if (time) parts.push(`t=${time}`);
  if (population?.open) parts.push(`population=${formatPopulation(population)}`);
  // The run also decides where a selected resident is on the way.
  if (roads?.open || (population?.open && roads && roads.run !== defaultRoads.run)) {
    parts.push(`roads=${formatRoads(roads)}`);
  }
  if (visible && LAYER_IDS.some((id) => visible[id] !== defaultVisibility[id])) {
    parts.push(`layers=${LAYER_IDS.filter((id) => visible[id]).join(",")}`);
  }
  if (colorBy && colorBy !== DEFAULT_COLOR_MODE) parts.push(`color=${colorBy}`);
  if (quality && quality !== DEFAULT_QUALITY) parts.push(`quality=${quality}`);
  return parts.length > 0 ? `#${parts.join("&")}` : "";
}
