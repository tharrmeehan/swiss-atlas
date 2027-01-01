/**
 * From the earth-centred coordinates of 3D Tiles to those of the map.
 *
 * Everything here is 64-bit. One unit of the map is the width of the world in Web Mercator, like the
 * positions of vehicles.
 */

/** WGS84. */
const A = 6_378_137;
const F = 1 / 298.257223563;
const B = A * (1 - F);
const E2 = F * (2 - F);
const EP2 = E2 / (1 - E2);
const WORLD_M = 2 * Math.PI * A;

/** Column by column, as in WebGL and 3D Tiles. */
export type Matrix = readonly number[];
export type Vector = [x: number, y: number, z: number];

/** Longitude and latitude in radians, height in metres above the frame of the source. */
export function geodetic(x: number, y: number, z: number, out: Vector): Vector {
  const p = Math.hypot(x, y);
  const turn = Math.atan2(z * A, p * B);
  const [sine, cosine] = [Math.sin(turn), Math.cos(turn)];
  const latitude = Math.atan2(z + EP2 * B * sine ** 3, p - E2 * A * cosine ** 3);
  const s = Math.sin(latitude);
  out[0] = Math.atan2(y, x);
  out[1] = latitude;
  // Stable at every latitude, unlike `p / cos(latitude) - N`.
  out[2] = p * Math.cos(latitude) + z * s - A * Math.sqrt(1 - E2 * s * s);
  return out;
}

export const mercatorX = (longitude: number): number => longitude / (2 * Math.PI) + 0.5;

export const mercatorY = (latitude: number): number =>
  0.5 - Math.atanh(Math.sin(latitude)) / (2 * Math.PI);

/** Units of the map per metre, in every direction, also upwards. */
export const unitsPerMetre = (latitude: number): number => 1 / (WORLD_M * Math.cos(latitude));

/** The latitude a place of the map lies at, in radians. */
export const latitudeOf = (y: number): number => Math.asin(Math.tanh((0.5 - y) * 2 * Math.PI));

export function multiply(a: Matrix, b: Matrix): Matrix {
  const result = new Array<number>(16);
  for (let column = 0; column < 4; column++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row]! * b[column * 4 + k]!;
      result[column * 4 + row] = sum;
    }
  }
  return result;
}

export function transform(matrix: Matrix, [x, y, z]: Readonly<Vector>): Vector {
  return [0, 1, 2].map(
    (row) => matrix[row]! * x + matrix[4 + row]! * y + matrix[8 + row]! * z + matrix[12 + row]!,
  ) as Vector;
}
