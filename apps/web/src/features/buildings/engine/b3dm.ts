/** Reads a tile of buildings: header, tables and the meshes of its glTF. */
import type { Draco, Triangles } from "./draco";
import { multiply, type Matrix } from "./geodesy";

const HEADER = 28;
const GLTF = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BINARY_CHUNK = 0x004e4942;
const DRACO = "KHR_draco_mesh_compression";

/** glTF points up with y, 3D Tiles with z. */
const Y_UP_TO_Z_UP: Matrix = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1];

export type Part = Triangles & {
  /** From the positions to earth-centred metres, without the transform of the tile. */
  readonly matrix: Matrix;
};

export type Model = { readonly buildings: number; readonly parts: readonly Part[] };

type Node = {
  mesh?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
};
type Primitive = {
  mode?: number;
  extensions?: Record<string, { bufferView: number; attributes: Record<string, number> }>;
};
type Gltf = {
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: Node[];
  meshes?: { primitives: Primitive[] }[];
  bufferViews?: { byteOffset?: number; byteLength: number }[];
  extensionsRequired?: string[];
};

export class UnsupportedContent extends Error {
  override name = "UnsupportedContent";
}

export function readB3dm(buffer: ArrayBuffer, draco: Draco): Model {
  const view = new DataView(buffer);
  const magic =
    buffer.byteLength < HEADER ? "" : String.fromCharCode(...new Uint8Array(buffer, 0, 4));
  if (magic !== "b3dm") throw new UnsupportedContent(`content "${magic}" is not b3dm`);
  const [featureJson, featureBinary, batchJson, batchBinary] = [12, 16, 20, 24].map((at) =>
    view.getUint32(at, true),
  ) as [number, number, number, number];
  const features = JSON.parse(text(buffer, HEADER, featureJson) || "{}") as {
    BATCH_LENGTH?: number;
    RTC_CENTER?: unknown;
  };
  const centre = features.RTC_CENTER ?? [0, 0, 0];
  if (!isNumbers(centre, 3)) throw new UnsupportedContent("RTC_CENTER is not a list");
  const start = HEADER + featureJson + featureBinary + batchJson + batchBinary;
  const { gltf, binary } = readGlb(buffer, start);
  const toTile = multiply(translation(centre), Y_UP_TO_Z_UP);

  const parts: Part[] = [];
  const visit = (index: number, parent: Matrix): void => {
    const node = gltf.nodes?.[index];
    if (!node) throw new Error(`glTF has no node ${index}`);
    const matrix = multiply(parent, localMatrix(node));
    for (const primitive of node.mesh === undefined
      ? []
      : (gltf.meshes?.[node.mesh]?.primitives ?? [])) {
      parts.push({ ...readPrimitive(primitive, gltf, binary, draco), matrix });
    }
    for (const child of node.children ?? []) visit(child, matrix);
  };
  for (const index of gltf.scenes?.[gltf.scene ?? 0]?.nodes ?? []) visit(index, toTile);
  return { buildings: features.BATCH_LENGTH ?? 0, parts };
}

function readGlb(buffer: ArrayBuffer, start: number): { gltf: Gltf; binary: Uint8Array } {
  const view = new DataView(buffer, start);
  if (view.getUint32(0, true) !== GLTF || view.getUint32(4, true) !== 2) {
    throw new UnsupportedContent("the tile holds no glTF 2.0");
  }
  const end = Math.min(view.getUint32(8, true), view.byteLength);
  let gltf: Gltf | null = null;
  let binary = new Uint8Array();
  for (let at = 12; at + 8 <= end;) {
    const [length, type] = [view.getUint32(at, true), view.getUint32(at + 4, true)];
    if (at + 8 + length > end) throw new Error("the tile ends early");
    if (type === JSON_CHUNK) gltf = JSON.parse(text(buffer, start + at + 8, length)) as Gltf;
    else if (type === BINARY_CHUNK) binary = new Uint8Array(buffer, start + at + 8, length);
    at += 8 + length;
  }
  if (!gltf) throw new Error("the glTF has no description");
  const foreign = gltf.extensionsRequired?.find((name) => name !== DRACO);
  if (foreign !== undefined) throw new UnsupportedContent(`glTF needs ${foreign}`);
  return { gltf, binary };
}

function readPrimitive(
  primitive: Primitive,
  gltf: Gltf,
  binary: Uint8Array,
  draco: Draco,
): Triangles {
  const packed = primitive.extensions?.[DRACO];
  if (!packed || (primitive.mode ?? 4) !== 4) {
    throw new UnsupportedContent("only triangles packed with Draco can be read");
  }
  const view = gltf.bufferViews?.[packed.bufferView];
  const { POSITION: position, _BATCHID: batch } = packed.attributes;
  if (!view || position === undefined || batch === undefined) {
    throw new UnsupportedContent("the buildings of a mesh are not numbered");
  }
  const offset = view.byteOffset ?? 0;
  return draco(binary.subarray(offset, offset + view.byteLength), { position, batch });
}

function localMatrix(node: Node): Matrix {
  if (node.matrix) return node.matrix;
  const [x = 0, y = 0, z = 0, w = 1] = node.rotation ?? [];
  const [sx = 1, sy = 1, sz = 1] = node.scale ?? [];
  const [tx = 0, ty = 0, tz = 0] = node.translation ?? [];
  return [
    (1 - 2 * (y * y + z * z)) * sx,
    2 * (x * y + z * w) * sx,
    2 * (x * z - y * w) * sx,
    0,
    2 * (x * y - z * w) * sy,
    (1 - 2 * (x * x + z * z)) * sy,
    2 * (y * z + x * w) * sy,
    0,
    2 * (x * z + y * w) * sz,
    2 * (y * z - x * w) * sz,
    (1 - 2 * (x * x + y * y)) * sz,
    0,
    tx,
    ty,
    tz,
    1,
  ];
}

const translation = ([x = 0, y = 0, z = 0]: readonly number[]): Matrix => [
  1,
  0,
  0,
  0,
  0,
  1,
  0,
  0,
  0,
  0,
  1,
  0,
  x,
  y,
  z,
  1,
];

const text = (buffer: ArrayBuffer, start: number, length: number): string =>
  new TextDecoder().decode(new Uint8Array(buffer, start, length));

export const isNumbers = (value: unknown, length: number): value is number[] =>
  Array.isArray(value) && value.length === length && value.every((item) => Number.isFinite(item));
