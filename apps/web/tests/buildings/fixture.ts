/**
 * A hamlet that does not exist, in the formats of the federal services.
 *
 * Every house has known measures, so tests can say where its corners have to appear. The positions
 * come from the textbook formula for earth-centred coordinates, not from the code under test.
 */
import createEncoder from "draco3dgltf/draco_encoder_gltf_nodejs.js";

const A = 6_378_137;
const E2 = 0.0066943799901413165;
const RADIANS = Math.PI / 180;

export const HAMLET = { longitude: 8.3065, latitude: 47.4745 } as const;
/** Metres per degree at the hamlet. */
export const EAST_M = ((Math.PI * A) / 180) * Math.cos(HAMLET.latitude * RADIANS) * 1.00182;
export const NORTH_M = 111_187;

export type Point = [x: number, y: number, z: number];

export function earthCentred(longitude: number, latitude: number, height: number): Point {
  const [lon, lat] = [longitude * RADIANS, latitude * RADIANS];
  const normal = A / Math.sqrt(1 - E2 * Math.sin(lat) ** 2);
  return [
    (normal + height) * Math.cos(lat) * Math.cos(lon),
    (normal + height) * Math.cos(lat) * Math.sin(lon),
    (normal * (1 - E2) + height) * Math.sin(lat),
  ];
}

/** Degrees at a distance in metres from the hamlet. */
export const placeAt = (east: number, north: number): [longitude: number, latitude: number] => [
  HAMLET.longitude + east / EAST_M,
  HAMLET.latitude + north / NORTH_M,
];

/** The slope the hamlet stands on: 400 m, and one metre more for every ten to the north. */
export const groundAt = (latitude: number): number =>
  400 + ((latitude - HAMLET.latitude) * NORTH_M) / 10;

export type House = {
  /** Centre, in metres from the hamlet. */
  readonly east: number;
  readonly north: number;
  readonly width: number;
  readonly depth: number;
  /** Heights over the ground at the centre. */
  readonly eaves: number;
  readonly ridge: number;
};

export const house = (east: number, north: number, size = 1): House => ({
  east,
  north,
  width: 20 * size,
  depth: 12 * size,
  eaves: 6 * size,
  ridge: 10 * size,
});

/** Walls reach 3 m under the lowest ground, like those of the source. The ridge runs east to west. */
function corners({ east, north, width, depth, eaves, ridge }: House): Point[] {
  const at = (x: number, y: number, over: number): Point => {
    const [longitude, latitude] = placeAt(east + x * width, north + y * depth);
    return [longitude, latitude, groundAt(placeAt(0, north)[1]) + over];
  };
  const foot = -depth / 20 - 3;
  return [
    at(-0.5, -0.5, foot),
    at(0.5, -0.5, foot),
    at(0.5, 0.5, foot),
    at(-0.5, 0.5, foot),
    at(-0.5, -0.5, eaves),
    at(0.5, -0.5, eaves),
    at(0.5, 0.5, eaves),
    at(-0.5, 0.5, eaves),
    at(-0.5, 0, ridge),
    at(0.5, 0, ridge),
  ];
}

const FACES = [
  [0, 2, 1, 0, 3, 2],
  [0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6],
  [1, 2, 6, 1, 6, 5, 5, 6, 9, 3, 0, 4, 3, 4, 7, 7, 4, 8],
  [4, 5, 9, 4, 9, 8, 6, 7, 8, 6, 8, 9],
].flat();
/** Above the ground. The floor is below. */
export const TRIANGLES_PER_HOUSE = FACES.length / 3 - 2;

const encoder = await createEncoder();

function pack(points: readonly Point[], batches: readonly number[]): Uint8Array {
  const mesh = new encoder.Mesh();
  const builder = new encoder.MeshBuilder();
  builder.AddFacesToMesh(mesh, points.length / 3, Uint32Array.from(points.keys()));
  const position = builder.AddFloatAttribute(
    mesh,
    encoder.POSITION,
    points.length,
    3,
    new Float32Array(points.flat()),
  );
  const batch = builder.AddFloatAttribute(
    mesh,
    encoder.GENERIC,
    points.length,
    1,
    new Float32Array(batches),
  );
  if (position !== 0 || batch !== 1) throw new Error("attributes are numbered differently");
  const packer = new encoder.Encoder();
  packer.SetAttributeQuantization(encoder.POSITION, 14);
  // Numbers of buildings are packed with a loss, as in the source.
  packer.SetAttributeQuantization(encoder.GENERIC, 9);
  const bytes = new encoder.DracoInt8Array();
  const length = packer.EncodeMeshToDracoBuffer(mesh, bytes);
  return Uint8Array.from({ length }, (_, at) => bytes.GetValue(at));
}

const join = (...parts: readonly Uint8Array[]): ArrayBuffer => {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    result.set(part, at);
    at += part.length;
  }
  return result.buffer;
};
const json = (value: unknown): Uint8Array => {
  const text = JSON.stringify(value);
  return new TextEncoder().encode(text.padEnd(Math.ceil(text.length / 8) * 8));
};
const words = (...values: number[]): Uint8Array => new Uint8Array(Uint32Array.from(values).buffer);

/** One tile. `moved` is taken out of the coordinates, for a tile that has it as its transform. */
export function b3dm(
  houses: readonly House[],
  { moved = [0, 0, 0] as Point, gltf: change = {} } = {},
): ArrayBuffer {
  const centre = earthCentred(HAMLET.longitude, HAMLET.latitude, 0);
  const points: Point[] = [];
  const batches: number[] = [];
  for (const [number, item] of houses.entries()) {
    const own = corners(item);
    for (const corner of FACES) {
      const [x, y, z] = earthCentred(...own[corner]!).map((value, axis) => value - centre[axis]!);
      // glTF points up with y.
      points.push([x!, z!, -y!]);
      batches.push(number);
    }
  }
  const packed = pack(points, batches);
  const binary = new Uint8Array(Math.ceil(packed.length / 4) * 4);
  binary.set(packed);
  const document = json({
    asset: { version: "2.0" },
    extensionsUsed: ["KHR_draco_mesh_compression"],
    extensionsRequired: ["KHR_draco_mesh_compression"],
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [
      {
        primitives: [
          {
            attributes: { POSITION: 0, _BATCHID: 1 },
            indices: 2,
            extensions: {
              KHR_draco_mesh_compression: {
                bufferView: 0,
                attributes: { POSITION: 0, _BATCHID: 1 },
              },
            },
          },
        ],
      },
    ],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: packed.length }],
    buffers: [{ byteLength: binary.length }],
    ...change,
  });
  const glb = join(
    words(0x46546c67, 2, 28 + document.length + binary.length, document.length, 0x4e4f534a),
    document,
    words(binary.length, 0x004e4942),
    binary,
  );
  const features = json({
    BATCH_LENGTH: houses.length,
    RTC_CENTER: centre.map((value, axis) => value - moved[axis]!),
  });
  return join(
    new TextEncoder().encode("b3dm"),
    words(1, 28 + features.length + glb.byteLength, features.length, 0, 0, 0),
    features,
    new Uint8Array(glb),
  );
}

/** A region in radians around a rectangle in metres from the hamlet. */
export function region(west: number, south: number, east: number, north: number): number[] {
  const [w, s] = placeAt(west, south);
  const [e, n] = placeAt(east, north);
  return [w * RADIANS, s * RADIANS, e * RADIANS, n * RADIANS, 380, 440];
}

/** The slope as a tile in the format `quantized-mesh`: two triangles. */
export function terrain(y: number, zoom = 15): ArrayBuffer {
  const size = 180 / 2 ** zoom;
  const [low, high] = [groundAt(y * size - 90), groundAt((y + 1) * size - 90)];
  const head = new DataView(new ArrayBuffer(92));
  head.setFloat32(24, low, true);
  head.setFloat32(28, high, true);
  head.setUint32(88, 4, true);
  const zigzag = (values: number[]) =>
    values.map((value, at) => {
      const step = value - (values[at - 1] ?? 0);
      return (step << 1) ^ (step >> 31);
    });
  const axes = [
    [0, 32767, 0, 32767],
    [0, 0, 32767, 32767],
    [0, 0, 32767, 32767],
  ].flatMap(zigzag);
  // 0 1 2, then 2 1 3, as "the highest so far minus this one".
  const indices = [0, 0, 0, 1, 2, 0];
  return join(
    new Uint8Array(head.buffer),
    new Uint8Array(Uint16Array.from(axes).buffer),
    words(2),
    new Uint8Array(Uint16Array.from(indices).buffer),
  );
}

const TILES = "https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1";
const GROUND = "https://3d.geo.admin.ch/ch.swisstopo.terrain.3d/v1";

const region_ = (...sides: [number, number, number, number]) => ({ region: region(...sides) });
const row = (from: number, north: number): House[] =>
  [0, 1, 2].map((index) => house(from + index * 40, north));

/** Two neighbouring tiles, and an empty one further east. */
export const WEST_HOUSES = [...row(-130, 20), ...row(-130, -30)];
export const EAST_HOUSES = [...row(30, 20), ...row(30, -30)];

/** What the two services answer, or `null` for an address they do not know. */
export function service(path: string): Uint8Array<ArrayBuffer> | null {
  const body = bodyOf(path);
  if (body === null) return null;
  return body instanceof ArrayBuffer
    ? new Uint8Array(body)
    : new TextEncoder().encode(JSON.stringify(body));
}

function bodyOf(path: string): ArrayBuffer | object | null {
  const ground = /\/20300101\/15\/\d+\/(\d+)\.terrain/.exec(path);
  if (ground) return terrain(Number(ground[1]));
  switch (path.split("?")[0]) {
    case `${GROUND}/layer.json`:
      return {
        format: "quantized-mesh-1.0",
        projection: "EPSG:4326",
        scheme: "tms",
        tiles: ["20300101/{z}/{x}/{y}.terrain?v={version}"],
        version: "1.0.0",
        maxzoom: 18,
      };
    case `${TILES}/tileset.json`:
      return {
        asset: { version: "1.1" },
        geometricError: 5000,
        root: {
          boundingVolume: region_(-5000, -5000, 5000, 5000),
          refine: "ADD",
          geometricError: 5000,
          children: [
            {
              boundingVolume: region_(-5000, -5000, 5000, 5000),
              geometricError: 500,
              content: { uri: "20300101/hamlet/tileset.json" },
            },
          ],
        },
      };
    case `${TILES}/20300101/hamlet/tileset.json`:
      return {
        asset: { version: "1.0" },
        geometricError: 500,
        root: {
          boundingVolume: region_(-5000, -5000, 5000, 5000),
          refine: "ADD",
          geometricError: 500,
          children: [
            {
              boundingVolume: region_(-160, -60, 0, 60),
              geometricError: 0,
              content: { uri: "11/west.b3dm" },
            },
            {
              boundingVolume: region_(0, -60, 160, 60),
              geometricError: 0,
              content: { uri: "./11/../11/east.b3dm" },
            },
          ],
        },
      };
    case `${TILES}/20300101/hamlet/11/west.b3dm`:
      return b3dm(WEST_HOUSES);
    case `${TILES}/20300101/hamlet/11/east.b3dm`:
      return b3dm(EAST_HOUSES);
    default:
      return null;
  }
}
