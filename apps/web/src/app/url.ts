/** Shareable view state in the URL hash: `#map=8.2/46.95/7.44&sel=canton:2&layers=rail,water` */
import { defaultVisibility, isLayerId, LAYER_IDS, type LayerId } from "../features/layers/registry";

export type Camera = {
  zoom: number;
  center: [lon: number, lat: number];
  bearing: number;
  pitch: number;
};

export type UrlState = {
  camera?: Camera;
  selectedId?: string;
  visible?: Record<LayerId, boolean>;
};

const inRange = (value: number, min: number, max: number) => value >= min && value <= max;

export function parseHash(hash: string): UrlState {
  const parameters = new URLSearchParams(hash.replace(/^#/, ""));
  const state: UrlState = {};

  const camera = parseCamera(parameters.get("map"));
  if (camera) state.camera = camera;

  const selected = parameters.get("sel");
  if (selected) state.selectedId = selected;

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

export function formatHash({ camera, selectedId, visible }: UrlState): string {
  const parts: string[] = [];
  if (camera) {
    const { zoom, center, bearing, pitch } = camera;
    const view = [zoom.toFixed(2), center[1].toFixed(4), center[0].toFixed(4)];
    if (bearing !== 0 || pitch !== 0) view.push(bearing.toFixed(0), pitch.toFixed(0));
    parts.push(`map=${view.join("/")}`);
  }
  if (selectedId) parts.push(`sel=${encodeURIComponent(selectedId).replaceAll("%3A", ":")}`);
  if (visible && LAYER_IDS.some((id) => visible[id] !== defaultVisibility[id])) {
    parts.push(`layers=${LAYER_IDS.filter((id) => visible[id]).join(",")}`);
  }
  return parts.length > 0 ? `#${parts.join("&")}` : "";
}
