/** The national artifacts that ship with the app. Tests read what visitors download. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Atlas } from "../src/domain/atlas";
import { catalogSchema, entityIndexSchema } from "../src/domain/contracts";

const read = (file: string): unknown =>
  JSON.parse(readFileSync(join(import.meta.dirname, "../public/data", file), "utf-8"));

export const atlas = new Atlas(entityIndexSchema.parse(read("index.json")).entities);
export const catalog = catalogSchema.parse(read("catalog.json"));

export function entity(id: string) {
  const found = atlas.get(id);
  if (!found) throw new Error(`${id} is not in the published index`);
  return found;
}
