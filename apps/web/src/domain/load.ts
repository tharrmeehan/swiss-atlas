import type { z } from "zod";
import { Atlas } from "./atlas";
import { catalogSchema, entityIndexSchema, type Catalog } from "./contracts";

/** Absolute URL of a published data file, valid for any deployment path. */
export function dataUrl(file: string): string {
  return new URL(`data/${file}`, document.baseURI).href;
}

export class DataError extends Error {
  override name = "DataError";
}

/** `until` holds back a file that has arrived, for example until the map is complete. */
export async function load<T extends z.ZodType>(
  file: string,
  schema: T,
  signal: AbortSignal,
  until?: Promise<void>,
): Promise<z.infer<T>> {
  const response = await fetch(dataUrl(file), { signal, priority: until ? "low" : "auto" });
  await until;
  if (!response.ok) throw new DataError(`${file} returned HTTP ${response.status}`);
  return parseJson(file, schema, await response.json());
}

export function parseJson<T extends z.ZodType>(
  file: string,
  schema: T,
  document: unknown,
): z.infer<T> {
  const parsed = schema.safeParse(document);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new DataError(
      `${file} does not match the data contract at ${issue?.path.join(".") ?? "root"}`,
    );
  }
  return parsed.data;
}

export async function loadAtlas(signal: AbortSignal): Promise<Atlas> {
  return new Atlas((await load("index.json", entityIndexSchema, signal)).entities);
}

export function loadCatalog(signal: AbortSignal): Promise<Catalog> {
  return load("catalog.json", catalogSchema, signal);
}
