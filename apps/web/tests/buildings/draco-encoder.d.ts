/** The part of the Draco encoder the fixture uses. The package has no types of its own. */
declare module "draco3dgltf/draco_encoder_gltf_nodejs.js" {
  type Mesh = object;
  type Bytes = { GetValue: (at: number) => number };
  export type EncoderModule = {
    Encoder: new () => {
      SetAttributeQuantization: (attribute: number, bits: number) => void;
      EncodeMeshToDracoBuffer: (mesh: Mesh, bytes: Bytes) => number;
    };
    MeshBuilder: new () => {
      AddFacesToMesh: (mesh: Mesh, faces: number, indices: Uint32Array) => boolean;
      AddFloatAttribute: (
        mesh: Mesh,
        kind: number,
        points: number,
        components: number,
        values: Float32Array,
      ) => number;
    };
    Mesh: new () => Mesh;
    DracoInt8Array: new () => Bytes;
    POSITION: number;
    GENERIC: number;
  };
  export default function createEncoder(): Promise<EncoderModule>;
}
