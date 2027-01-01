/**
 * Heights of the ground from a tile in the format `quantized-mesh`.
 *
 * The triangles are drawn once into a regular grid. Looking up thousands of corners of buildings is
 * then a matter of four numbers each.
 */

const CELLS = 64;
const SIDE = CELLS + 1;
const UNIT = 32_767;

/** Number of a tile: column from the west, row from the south, `2 ** zoom` rows. */
export type TerrainKey = { readonly zoom: number; readonly x: number; readonly y: number };

export const terrainTileDegrees = (zoom: number): number => 180 / 2 ** zoom;

export type HeightGrid = {
  readonly west: number;
  readonly south: number;
  /** Width and height of the tile in degrees. */
  readonly size: number;
  readonly heights: Float32Array;
};

export function readTerrain(buffer: ArrayBuffer, { zoom, x, y }: TerrainKey): HeightGrid {
  const view = new DataView(buffer);
  const [lowest, highest] = [view.getFloat32(24, true), view.getFloat32(28, true)];
  const count = view.getUint32(88, true);
  let at = 92;
  const axis = (): Uint16Array => {
    const values = new Uint16Array(count);
    let value = 0;
    for (let index = 0; index < count; index++, at += 2) {
      const code = view.getUint16(at, true);
      value += (code >> 1) ^ -(code & 1);
      values[index] = value;
    }
    return values;
  };
  const [u, v, h] = [axis(), axis(), axis()];
  const wide = count > 65_536;
  const bytes = wide ? 4 : 2;
  at = Math.ceil(at / bytes) * bytes;
  const length = view.getUint32(at, true) * 3;
  at += 4;
  const indices = new Uint32Array(length);
  let next = 0;
  for (let index = 0; index < length; index++, at += bytes) {
    const code = wide ? view.getUint32(at, true) : view.getUint16(at, true);
    indices[index] = next - code;
    if (code === 0) next++;
  }

  const heights = new Float32Array(SIDE * SIDE).fill(NaN);
  const scale = CELLS / UNIT;
  const metres = (highest - lowest) / UNIT;
  for (let index = 0; index < length; index += 3) {
    const [a, b, c] = [indices[index]!, indices[index + 1]!, indices[index + 2]!];
    const [ax, ay] = [u[a]! * scale, v[a]! * scale];
    const [bx, by] = [u[b]! * scale - ax, v[b]! * scale - ay];
    const [cx, cy] = [u[c]! * scale - ax, v[c]! * scale - ay];
    const area = bx * cy - by * cx;
    if (area === 0) continue;
    const [east, north] = [Math.max(0, bx, cx), Math.max(0, by, cy)];
    for (let row = Math.ceil(ay + Math.min(0, by, cy)); row <= ay + north; row++) {
      for (let column = Math.ceil(ax + Math.min(0, bx, cx)); column <= ax + east; column++) {
        const [px, py] = [column - ax, row - ay];
        const toB = (px * cy - py * cx) / area;
        const toC = (bx * py - by * px) / area;
        if (toB < -1e-9 || toC < -1e-9 || toB + toC > 1 + 1e-9) continue;
        const height = h[a]! + toB * (h[b]! - h[a]!) + toC * (h[c]! - h[a]!);
        heights[row * SIDE + column] = lowest + height * metres;
      }
    }
  }
  const size = terrainTileDegrees(zoom);
  return { west: x * size - 180, south: y * size - 90, size, heights };
}

/** Height at a place in degrees, or `NaN` outside the tile. */
export function heightAt(grid: HeightGrid, longitude: number, latitude: number): number {
  const x = ((longitude - grid.west) / grid.size) * CELLS;
  const y = ((latitude - grid.south) / grid.size) * CELLS;
  if (!(x >= 0 && y >= 0 && x <= CELLS && y <= CELLS)) return NaN;
  const [column, row] = [Math.min(CELLS - 1, Math.floor(x)), Math.min(CELLS - 1, Math.floor(y))];
  const [dx, dy] = [x - column, y - row];
  const at = row * SIDE + column;
  const { heights } = grid;
  const south = heights[at]! * (1 - dx) + heights[at + 1]! * dx;
  const north = heights[at + SIDE]! * (1 - dx) + heights[at + SIDE + 1]! * dx;
  return south * (1 - dy) + north * dy;
}
