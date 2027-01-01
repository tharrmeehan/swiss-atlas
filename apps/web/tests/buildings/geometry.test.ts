import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { readB3dm } from "../../src/features/buildings/engine/b3dm";
import { loadDraco } from "../../src/features/buildings/engine/draco";
import { geodetic, mercatorX, mercatorY } from "../../src/features/buildings/engine/geodesy";
import {
  centresOf,
  cornersOf,
  standOnMap,
  type BuildingMesh,
} from "../../src/features/buildings/engine/mesh";
import { heightAt, readTerrain } from "../../src/features/buildings/engine/terrain";
import { mercator } from "../../src/features/mobility/data/timetable";
import {
  b3dm,
  earthCentred,
  EAST_M,
  groundAt,
  HAMLET,
  house,
  placeAt,
  terrain,
  TRIANGLES_PER_HOUSE,
} from "./fixture";

const wasm = readFileSync(
  createRequire(import.meta.url).resolve("draco3dgltf/draco_decoder_gltf.wasm"),
);
const draco = await loadDraco(Uint8Array.from(wasm).buffer);
const slope = (_: number, latitude: number) => groundAt(latitude);

/** Corners in metres from the hamlet, and over the ground. */
function placesOf({ origin, step, metre, vertices }: BuildingMesh): [number, number, number][] {
  const centre = mercator(HAMLET.longitude, HAMLET.latitude);
  return Array.from({ length: vertices.length / 4 }, (_, row) => [
    (origin[0] + vertices[row * 4]! * step[0] - centre.x) / metre,
    (centre.y - origin[1] - vertices[row * 4 + 1]! * step[1]) / metre,
    (vertices[row * 4 + 2]! * step[2]) / metre,
  ]);
}
const range = (values: number[]) => [Math.min(...values), Math.max(...values)];

describe("places on the map", () => {
  it.each([
    ["Basel", 7.5886, 47.5596, 260],
    ["Zermatt", 7.748, 46.021, 1610],
    ["below the sea", 8, 46, -50],
  ])("finds %s from earth-centred metres", (_name, longitude, latitude, height) => {
    const [x, y, h] = geodetic(...earthCentred(longitude, latitude, height), [0, 0, 0]);
    const expected = mercator(longitude, latitude);
    // A tenth of a millimetre on the ground.
    expect(Math.abs(mercatorX(x) - expected.x)).toBeLessThan(4e-12);
    expect(Math.abs(mercatorY(y) - expected.y)).toBeLessThan(4e-12);
    expect(h).toBeCloseTo(height, 4);
  });
});

describe("the ground", () => {
  it("is read from a tile of the terrain service", () => {
    const size = 180 / 2 ** 15;
    const y = Math.floor((HAMLET.latitude + 90) / size);
    const x = Math.floor((HAMLET.longitude + 180) / size);
    const grid = readTerrain(terrain(y), { zoom: 15, x, y });
    for (const share of [0, 0.31, 0.5, 0.99]) {
      const latitude = (y + share) * size - 90;
      expect(heightAt(grid, (x + 0.7) * size - 180, latitude)).toBeCloseTo(groundAt(latitude), 2);
    }
    expect(heightAt(grid, (x + 1.5) * size - 180, HAMLET.latitude)).toBeNaN();
  });
});

describe("a tile of buildings", () => {
  it("stands on the map with its measures, in the right place", () => {
    const mesh = standOnMap(cornersOf(readB3dm(b3dm([house(50, 80)]), draco), null), slope)!;
    const places = placesOf(mesh);
    const [west, east] = range(places.map(([x]) => x));
    const [south, north] = range(places.map(([, y]) => y));
    const [low, high] = range(places.map(([, , z]) => z));
    expect(west).toBeCloseTo(40, 0);
    expect(east).toBeCloseTo(60, 0);
    expect(south).toBeCloseTo(74, 0);
    expect(north).toBeCloseTo(86, 0);
    expect(low).toBe(0);
    expect(high).toBeCloseTo(10, 1);
    // The ridge runs through the middle of the roof.
    for (const [, y, z] of places) if (z > 9) expect(y).toBeCloseTo(80, 0);
    // Without the floor, which is under the ground.
    expect(mesh.indices.length / 3).toBe(TRIANGLES_PER_HOUSE);
    // Ten corners for 48 repeated ones.
    expect(places).toHaveLength(10);
  });

  it("puts neighbours on a slope on the same map, each with its own height", () => {
    // 200 m apart, and 20 m in height.
    const houses = [house(0, 0), house(0, 200)];
    const mesh = standOnMap(cornersOf(readB3dm(b3dm(houses), draco), null), slope)!;
    for (const { north } of houses) {
      const own = placesOf(mesh).filter(([, y]) => Math.abs(y - north) < 20);
      const [low, high] = range(own.map(([, , z]) => z));
      expect(low).toBe(0);
      expect(high).toBeCloseTo(10, 1);
    }
  });

  it("keeps buildings apart although their numbers are packed with a loss", () => {
    const houses = Array.from({ length: 300 }, (_, at) => house((at % 20) * 50, (at / 20) * 50));
    const model = readB3dm(b3dm(houses), draco);
    const centres = centresOf(cornersOf(model, null));
    expect(centres).toHaveLength(600);
    for (const [number, { east, north }] of houses.entries()) {
      const [longitude, latitude] = placeAt(east, north);
      expect(Math.abs(centres[number * 2]! - longitude) * EAST_M).toBeLessThan(0.3);
      expect(Math.abs(centres[number * 2 + 1]! - latitude) * EAST_M).toBeLessThan(0.3);
    }
  });

  it("applies the transform of a tile exactly once", () => {
    const moved: [number, number, number] = [1200, -3400, 560];
    const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...moved, 1];
    const plain = standOnMap(cornersOf(readB3dm(b3dm([house(0, 0)]), draco), null), slope)!;
    const tile = b3dm([house(0, 0)], { moved });
    const shifted = standOnMap(cornersOf(readB3dm(tile, draco), matrix), slope)!;
    for (const [at, place] of placesOf(shifted).entries()) {
      for (const [axis, value] of place.entries()) {
        expect(value).toBeCloseTo(placesOf(plain)[at]![axis]!, 2);
      }
    }
  });

  it("leaves out a building whose ground is not known", () => {
    const corners = cornersOf(readB3dm(b3dm([house(-50, 0), house(50, 0)]), draco), null);
    const half = (longitude: number, latitude: number) =>
      longitude < HAMLET.longitude ? NaN : groundAt(latitude);
    const mesh = standOnMap(corners, half)!;
    expect(Math.min(...placesOf(mesh).map(([x]) => x))).toBeGreaterThan(30);
    expect(standOnMap(corners, () => NaN)).toBeNull();
  });

  it("shows nothing of what lies under the ground", () => {
    const cellar = { ...house(0, 0), eaves: -2, ridge: -1 };
    expect(standOnMap(cornersOf(readB3dm(b3dm([cellar]), draco), null), slope)).toBeNull();
  });
});

describe("a broken tile", () => {
  const tile = b3dm([house(0, 0)]);
  it.each<[string, ArrayBuffer]>([
    ["an empty answer", new ArrayBuffer(0)],
    ["a page in HTML", new TextEncoder().encode(`<!doctype html>${" ".repeat(60)}`).buffer],
    ["half a tile", tile.slice(0, tile.byteLength / 2)],
    ["a damaged mesh", b3dm([house(0, 0)], { gltf: { bufferViews: [{ byteLength: 12 }] } })],
    ["a mesh without Draco", b3dm([house(0, 0)], { gltf: { meshes: [{ primitives: [{}] }] } })],
    [
      "an unknown extension",
      b3dm([house(0, 0)], { gltf: { extensionsRequired: ["EXT_meshopt_compression"] } }),
    ],
  ])("is refused: %s", (_name, buffer) => {
    expect(() => readB3dm(buffer, draco)).toThrow();
  });
});
