/**
 * Reader for the binary files of the pipeline. The writer is `pipelines/geo/src/atlas_geo/columns.py`.
 *
 * Unpacked, a file is a 32-bit header length, a JSON header, and little-endian arrays. They are used
 * in place, so that 260,000 bus trips cost no parsing and no objects.
 */
import { z } from "zod";
import { DataError } from "./load";

const ARRAYS = {
  uint8: Uint8Array,
  int16: Int16Array,
  uint16: Uint16Array,
  int32: Int32Array,
  uint32: Uint32Array,
} as const;

export type Column = Uint8Array | Int16Array | Uint16Array | Int32Array | Uint32Array;

const columnSchema = z.object({
  name: z.string(),
  type: z.enum(["uint8", "int16", "uint16", "int32", "uint32"]),
  length: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  delta: z.boolean(),
});
const columnsSchema = z.object({ columns: z.array(columnSchema) });

export type Container<T> = {
  header: T;
  column: (name: string) => Column;
  /** For columns a file only has when there is something to say. */
  has: (name: string) => boolean;
};

const aligned = (size: number) => Math.ceil(size / 8) * 8;

export function readContainer<T extends z.ZodType>(
  buffer: ArrayBuffer,
  schema: T,
): Container<z.infer<T>> {
  const size = buffer.byteLength < 4 ? 0 : new DataView(buffer).getUint32(0, true);
  if (size === 0 || 4 + size > buffer.byteLength) throw new DataError("data file is damaged");
  const json: unknown = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, size)));
  const header = schema.safeParse(json);
  const listed = columnsSchema.safeParse(json);
  if (!header.success || !listed.success) {
    const issue = (header.error ?? listed.error)?.issues[0];
    throw new DataError(
      `data file does not match the data contract at ${issue?.path.join(".") ?? "root"}`,
    );
  }
  const base = aligned(4 + size);
  const columns = new Map(listed.data.columns.map((column) => [column.name, column]));
  return {
    header: header.data,
    has: (name) => columns.has(name),
    column(name) {
      const entry = columns.get(name);
      if (!entry) throw new DataError(`data file has no column ${name}`);
      const Type = ARRAYS[entry.type];
      const start = base + entry.offset;
      if (start + entry.length * Type.BYTES_PER_ELEMENT > buffer.byteLength) {
        throw new DataError(`data file ends inside column ${name}`);
      }
      const stored = new Type(buffer, start, entry.length);
      return entry.delta ? cumulative(stored) : stored;
    },
  };
}

function cumulative(steps: Column): Uint32Array {
  const result = new Uint32Array(steps.length);
  let total = 0;
  for (let index = 0; index < steps.length; index++) {
    total += steps[index]!;
    result[index] = total;
  }
  return result;
}

/** Files are gzipped by the pipeline, because hosts do not compress unknown types. */
export async function unpack(response: Response): Promise<ArrayBuffer> {
  if (!response.body) throw new DataError("data file is empty");
  return new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}
