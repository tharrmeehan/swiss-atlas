/**
 * Puts the buildings of a tile on the flat map.
 *
 * The source gives heights above sea level. The map has no relief, so every building is lowered by
 * the height of the ground at its own centre. That is where the source measures the height of a
 * building from, so this height stays as published. What lies below is cut off: the source extends
 * walls to 3 m under the lowest ground.
 */
import type { Model } from "./b3dm";
import { geodetic, mercatorX, mercatorY, transform, unitsPerMetre, type Vector } from "./geodesy";

/** Ready for the graphics card. */
export type BuildingMesh = {
  /** Corner of the tile on the map, the one with the smallest coordinates. */
  readonly origin: readonly [x: number, y: number];
  /** Units of the map per step of a vertex, for x, y and up. */
  readonly step: readonly [x: number, y: number, z: number];
  /** Units of the map per metre. */
  readonly metre: number;
  /** x, y and height in steps, then an unused number that keeps rows aligned. */
  readonly vertices: Uint16Array;
  readonly indices: Uint16Array | Uint32Array;
};

/** Height of the ground at a place in degrees, in the frame of the buildings. */
export type Ground = (longitude: number, latitude: number) => number;

const STEPS = 65_535;
const DEGREES = 180 / Math.PI;

/** Corners of the buildings of a tile, each one once. */
export type Corners = {
  readonly count: number;
  /** Longitude and latitude in degrees, and height in metres. */
  readonly longitude: Float64Array;
  readonly latitude: Float64Array;
  readonly height: Float64Array;
  /** Building each corner belongs to. */
  readonly building: Uint32Array;
  readonly buildings: number;
  /** Triangles between the corners. */
  readonly indices: Uint32Array;
};

/** Every corner once per building. The source repeats them for each triangle. */
export function cornersOf(model: Model, tile: readonly number[] | null): Corners {
  const points = model.parts.reduce((sum, part) => sum + part.batches.length, 0);
  const longitude = new Float64Array(points);
  const latitude = new Float64Array(points);
  const height = new Float64Array(points);
  const building = new Uint32Array(points);
  const indices = new Uint32Array(model.parts.reduce((sum, part) => sum + part.indices.length, 0));
  let count = 0;
  let filled = 0;
  let buildings = model.buildings;
  const place: Vector = [0, 0, 0];
  for (const { positions, batches, indices: triangles, matrix } of model.parts) {
    const corner = new Uint32Array(batches.length);
    const bits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length);
    const size = 2 ** Math.ceil(Math.log2(Math.max(batches.length, 1) * 2));
    /** Point + 1 that first had the position, by hash. */
    const table = new Int32Array(size);
    for (let point = 0; point < batches.length; point++) {
      const at = point * 3;
      const batch = batches[point]!;
      let slot =
        Math.imul(bits[at]!, 0x9e3779b1) ^
        Math.imul(bits[at + 1]!, 0x85ebca77) ^
        Math.imul(bits[at + 2]!, 0xc2b2ae3d) ^
        Math.imul(batch, 0x27d4eb2f);
      slot = (slot ^ (slot >>> 15)) & (size - 1);
      for (;;) {
        const other = table[slot]! - 1;
        if (other < 0) break;
        const from = other * 3;
        if (
          bits[from] === bits[at] &&
          bits[from + 1] === bits[at + 1] &&
          bits[from + 2] === bits[at + 2] &&
          batches[other] === batch
        ) {
          break;
        }
        slot = (slot + 1) & (size - 1);
      }
      const known = table[slot]! - 1;
      if (known >= 0) {
        corner[point] = corner[known]!;
        continue;
      }
      table[slot] = point + 1;
      corner[point] = count;
      let world = transform(matrix, [positions[at]!, positions[at + 1]!, positions[at + 2]!]);
      if (tile) world = transform(tile, world);
      geodetic(...world, place);
      longitude[count] = place[0] * DEGREES;
      latitude[count] = place[1] * DEGREES;
      height[count] = place[2];
      building[count] = batch;
      buildings = Math.max(buildings, batch + 1);
      count++;
    }
    for (const index of triangles) indices[filled++] = corner[index]!;
  }
  return { count, longitude, latitude, height, building, buildings, indices };
}

/** Centre of every building in degrees: longitude, latitude. `NaN` for numbers without a corner. */
export function centresOf({ count, buildings, ...corners }: Corners): Float64Array {
  const [low, high] = [Infinity, -Infinity].map((start) =>
    new Float64Array(buildings * 2).fill(start),
  ) as [Float64Array, Float64Array];
  for (let corner = 0; corner < count; corner++) {
    const at = corners.building[corner]! * 2;
    low[at] = Math.min(low[at]!, corners.longitude[corner]!);
    high[at] = Math.max(high[at]!, corners.longitude[corner]!);
    low[at + 1] = Math.min(low[at + 1]!, corners.latitude[corner]!);
    high[at + 1] = Math.max(high[at + 1]!, corners.latitude[corner]!);
  }
  return low.map((value, at) => (value + high[at]!) / 2);
}

/** `null` when nothing of the tile stands above the ground. */
export function standOnMap(corners: Corners, ground: Ground): BuildingMesh | null {
  const centres = centresOf(corners);
  const grounds = new Float64Array(corners.buildings);
  for (let at = 0; at < grounds.length; at++) {
    grounds[at] = ground(centres[at * 2]!, centres[at * 2 + 1]!);
  }
  const { count, height, building, indices } = corners;
  const above = new Float64Array(count);
  for (let corner = 0; corner < count; corner++) {
    const metres = height[corner]! - grounds[building[corner]!]!;
    // A building without a known ground is left out, not guessed.
    above[corner] = metres > 0 ? metres : 0;
  }
  const kept: number[] = [];
  const row = new Int32Array(count).fill(-1);
  const used: number[] = [];
  let [west, north, east, south, top] = [Infinity, Infinity, -Infinity, -Infinity, 0];
  for (let index = 0; index < indices.length; index += 3) {
    const triangle = [indices[index]!, indices[index + 1]!, indices[index + 2]!] as const;
    const [a, b, c] = triangle;
    // Floors, and walls below the ground. Corners that were welded leave lines without an area.
    if (above[a]! <= 0 && above[b]! <= 0 && above[c]! <= 0) continue;
    if (a === b || b === c || a === c) continue;
    for (const corner of triangle) {
      if (row[corner]! < 0) {
        row[corner] = used.length;
        used.push(corner);
        const x = mercatorX(corners.longitude[corner]! / DEGREES);
        const y = mercatorY(corners.latitude[corner]! / DEGREES);
        west = Math.min(west, x);
        east = Math.max(east, x);
        north = Math.min(north, y);
        south = Math.max(south, y);
        top = Math.max(top, above[corner]!);
      }
      kept.push(row[corner]!);
    }
  }
  if (kept.length === 0) return null;
  const metre = unitsPerMetre(corners.latitude[used[0]!]! / DEGREES);
  const [dx, dy, dz] = [(east - west) / STEPS, (south - north) / STEPS, top / STEPS];
  const vertices = new Uint16Array(used.length * 4);
  for (const [index, corner] of used.entries()) {
    const at = index * 4;
    vertices[at] = Math.round((mercatorX(corners.longitude[corner]! / DEGREES) - west) / dx);
    vertices[at + 1] = Math.round((mercatorY(corners.latitude[corner]! / DEGREES) - north) / dy);
    vertices[at + 2] = Math.round(above[corner]! / dz);
  }
  return {
    origin: [west, north],
    step: [dx, dy, dz * metre],
    metre,
    vertices,
    // The highest short number does not stand for a corner but for a break in the drawing.
    indices: used.length > 65_535 ? Uint32Array.from(kept) : Uint16Array.from(kept),
  };
}
