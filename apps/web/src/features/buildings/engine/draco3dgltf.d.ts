/** The part of the Draco decoder the buildings use. The package has no types of its own. */
declare module "draco3dgltf/draco_decoder_gltf_nodejs.js" {
  export type DracoAttribute = { num_components: () => number };
  export type DracoMesh = {
    ptr: number;
    num_faces: () => number;
    num_points: () => number;
  };
  export type DracoStatus = { ok: () => boolean; error_msg: () => string };
  export type DracoDecoder = {
    DecodeArrayToMesh: (data: Int8Array, size: number, mesh: DracoMesh) => DracoStatus;
    GetAttributeByUniqueId: (mesh: DracoMesh, id: number) => DracoAttribute;
    GetAttributeDataArrayForAllPoints: (
      mesh: DracoMesh,
      attribute: DracoAttribute,
      type: number,
      bytes: number,
      pointer: number,
    ) => boolean;
    GetTrianglesUInt32Array: (mesh: DracoMesh, bytes: number, pointer: number) => boolean;
  };
  export type DracoModule = {
    Decoder: new () => DracoDecoder;
    Mesh: new () => DracoMesh;
    DT_FLOAT32: number;
    HEAPF32: Float32Array;
    HEAPU32: Uint32Array;
    _malloc: (bytes: number) => number;
    _free: (pointer: number) => void;
    destroy: (object: unknown) => void;
  };
  export default function createDecoder(options: { wasmBinary: ArrayBuffer }): Promise<DracoModule>;
}
