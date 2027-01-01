/** Draco meshes to plain arrays. The source publishes no other kind. */
import createDecoder, { type DracoModule } from "draco3dgltf/draco_decoder_gltf_nodejs.js";

export type Triangles = {
  /** x, y, z per point. */
  readonly positions: Float32Array;
  /** Number of the building per point, within its tile. */
  readonly batches: Uint16Array;
  readonly indices: Uint32Array;
};

export type Draco = (
  data: Uint8Array,
  attributes: { readonly position: number; readonly batch: number },
) => Triangles;

export async function loadDraco(wasmBinary: ArrayBuffer): Promise<Draco> {
  const draco = await createDecoder({ wasmBinary });
  return (data, attributes) => decode(draco, data, attributes);
}

function decode(draco: DracoModule, data: Uint8Array, attributes: Parameters<Draco>[1]): Triangles {
  const decoder = new draco.Decoder();
  const mesh = new draco.Mesh();
  try {
    const bytes = new Int8Array(data.buffer, data.byteOffset, data.byteLength);
    const status = decoder.DecodeArrayToMesh(bytes, bytes.length, mesh);
    if (!status.ok() || mesh.ptr === 0) throw new Error(`Draco: ${status.error_msg()}`);
    const points = mesh.num_points();
    const indices = mesh.num_faces() * 3;
    // The heap can move while it grows, so its views are only read after the call.
    const copy = (
      length: number,
      fill: (bytes: number, pointer: number) => boolean,
      heap: () => Float32Array | Uint32Array,
    ) => {
      const pointer = draco._malloc(length * 4);
      try {
        if (!fill(length * 4, pointer)) throw new Error("Draco: incomplete mesh");
        return heap().slice(pointer / 4, pointer / 4 + length);
      } finally {
        draco._free(pointer);
      }
    };
    const attribute = (id: number, components: number) => {
      const source = decoder.GetAttributeByUniqueId(mesh, id);
      if (source.num_components() !== components) throw new Error("Draco: unexpected attribute");
      return copy(
        points * components,
        (size, pointer) =>
          decoder.GetAttributeDataArrayForAllPoints(mesh, source, draco.DT_FLOAT32, size, pointer),
        () => draco.HEAPF32,
      ) as Float32Array;
    };
    return {
      positions: attribute(attributes.position, 3),
      // Packed like any other number, they come back as 2.9998 instead of 3.
      batches: Uint16Array.from(attribute(attributes.batch, 1), Math.round),
      indices: copy(
        indices,
        (size, pointer) => decoder.GetTrianglesUInt32Array(mesh, size, pointer),
        () => draco.HEAPU32,
      ) as Uint32Array,
    };
  } finally {
    draco.destroy(mesh);
    draco.destroy(decoder);
  }
}
