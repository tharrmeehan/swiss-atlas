/**
 * Shareable view state in the URL hash:
 * `#map=8.2/46.95/7.44&sel=canton:2&layers=rail,water&t=2027-01-13T07:42`
 */
import { TRANSIT_MODES, type TransitMode } from "../domain/contracts";
import { defaultVisibility, isLayerId, LAYER_IDS, type LayerId } from "../features/layers/registry";

export type Camera = {
  zoom: number;
  center: [lon: number, lat: number];
  bearing: number;
  pitch: number;
};

/** Rows of the timetable change with every edition, so a link names the edition it belongs to. */
export type LinkedTrip = { edition: string; mode: TransitMode; trip: number; day: number };

export type UrlState = {
  camera?: Camera;
  selectedId?: string;
  trip?: LinkedTrip;
  /** Local date and time of a paused playback. */
  time?: string;
  visible?: Record<LayerId, boolean>;
};

const inRange = (value: number, min: number, max: number) => value >= min && value <= max;

export function parseHash(hash: string): UrlState {
  const parameters = new URLSearchParams(hash.replace(/^#/, ""));
  const state: UrlState = {};

  const camera = parseCamera(parameters.get("map"));
  if (camera) state.camera = camera;

  const selected = parameters.get("sel");
  const trip = parseTrip(selected);
  if (trip) state.trip = trip;
  else if (selected && !selected.startsWith("trip:")) state.selectedId = selected;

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
  return state;
}

function parseTrip(value: string | null): LinkedTrip | undefined {
  const [, edition, name, trip, day] =
    /^trip:(\w+)\/([a-z]+)\/(\d+)\/(\d+)$/.exec(value ?? "") ?? [];
  const mode = TRANSIT_MODES.find((candidate) => candidate === name);
  return edition && mode ? { edition, mode, trip: Number(trip), day: Number(day) } : undefined;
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

export function formatHash({ camera, selectedId, trip, time, visible }: UrlState): string {
  const parts: string[] = [];
  if (camera) {
    const { zoom, center, bearing, pitch } = camera;
    const view = [zoom.toFixed(2), center[1].toFixed(4), center[0].toFixed(4)];
    if (bearing !== 0 || pitch !== 0) view.push(bearing.toFixed(0), pitch.toFixed(0));
    parts.push(`map=${view.join("/")}`);
  }
  if (selectedId) parts.push(`sel=${encodeURIComponent(selectedId).replaceAll("%3A", ":")}`);
  if (trip) parts.push(`sel=trip:${trip.edition}/${trip.mode}/${trip.trip}/${trip.day}`);
  if (time) parts.push(`t=${time}`);
  if (visible && LAYER_IDS.some((id) => visible[id] !== defaultVisibility[id])) {
    parts.push(`layers=${LAYER_IDS.filter((id) => visible[id]).join(",")}`);
  }
  return parts.length > 0 ? `#${parts.join("&")}` : "";
}
