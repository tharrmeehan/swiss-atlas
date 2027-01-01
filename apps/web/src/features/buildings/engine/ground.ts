/** Heights of the ground from the federal terrain service, a few tiles at a time. */
import { UnsupportedContent } from "./b3dm";
import type { Ground } from "./mesh";
import { request, type Net } from "./requests";
import {
  heightAt,
  readTerrain,
  terrainTileDegrees,
  type HeightGrid,
  type TerrainKey,
} from "./terrain";

/**
 * Tiles of about 400 by 600 m. The height of a building over this ground differs from the published
 * one by 2 m or less for 95% of the buildings. Finer tiles gain little and are four times as many.
 */
const ZOOM = 15;
const KEPT = 160;

export type Terrain = {
  /** Loads the ground at places given as longitude, latitude, longitude, … in degrees. */
  at: (places: Float64Array) => Promise<Ground>;
};

/** `signal` gives the one in force: a terrain outlives the loads that are stopped. */
export async function openTerrain(
  net: Net,
  url: string,
  signal: () => AbortSignal,
): Promise<Terrain> {
  const layer = JSON.parse(new TextDecoder().decode(await request(net, url, signal()))) as {
    format?: unknown;
    projection?: unknown;
    scheme?: unknown;
    tiles?: unknown;
    version?: unknown;
    maxzoom?: unknown;
  };
  const [template] = Array.isArray(layer.tiles) ? (layer.tiles as unknown[]) : [];
  if (
    layer.format !== "quantized-mesh-1.0" ||
    layer.projection !== "EPSG:4326" ||
    layer.scheme !== "tms" ||
    typeof template !== "string" ||
    !(Number(layer.maxzoom) >= ZOOM)
  ) {
    throw new UnsupportedContent("the terrain service has another format");
  }
  const size = terrainTileDegrees(ZOOM);
  const grids = new Map<string, HeightGrid | Promise<HeightGrid>>();
  const keyOf = (longitude: number, latitude: number): TerrainKey => ({
    zoom: ZOOM,
    x: Math.floor((longitude + 180) / size),
    y: Math.floor((latitude + 90) / size),
  });
  const name = ({ x, y }: TerrainKey) => `${x}/${y}`;

  const load = async (key: TerrainKey): Promise<HeightGrid> => {
    const address = template
      .replace("{z}", String(key.zoom))
      .replace("{x}", String(key.x))
      .replace("{y}", String(key.y))
      .replace("{version}", String(layer.version));
    const grid = readTerrain(await request(net, new URL(address, url).href, signal()), key);
    grids.set(name(key), grid);
    return grid;
  };

  return {
    at: async (places) => {
      const needed = new Map<string, TerrainKey>();
      for (let at = 0; at < places.length; at += 2) {
        if (Number.isNaN(places[at]!)) continue;
        const key = keyOf(places[at]!, places[at + 1]!);
        needed.set(name(key), key);
      }
      const ground = new Map<string, HeightGrid>();
      await Promise.all(
        [...needed].map(async ([id, key]) => {
          const loading = grids.get(id) ?? load(key);
          // Last in the map means used last.
          grids.delete(id);
          grids.set(id, loading);
          try {
            ground.set(id, await loading);
          } catch (error) {
            // The next one who needs it asks again.
            if (grids.get(id) === loading) grids.delete(id);
            throw error;
          }
        }),
      );
      for (const id of grids.keys()) {
        if (grids.size <= KEPT) break;
        grids.delete(id);
      }
      return (longitude, latitude) => {
        const grid = ground.get(name(keyOf(longitude, latitude)));
        return grid ? heightAt(grid, longitude, latitude) : NaN;
      };
    },
  };
}
