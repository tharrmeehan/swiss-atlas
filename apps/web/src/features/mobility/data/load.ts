import { transitManifestSchema, type TransitManifest } from "../../../domain/contracts";
import { DataError, dataUrl, load } from "../../../domain/load";
import { unpack } from "../../../domain/container";
import { parseTimetable, type Timetable } from "./timetable";

export function loadTransitManifest(signal: AbortSignal): Promise<TransitManifest> {
  return load("transit.json", transitManifestSchema, signal);
}

export async function loadTimetable(
  path: string,
  dayCount: number,
  signal: AbortSignal,
): Promise<Timetable> {
  // The map comes first: on a slow connection its tiles matter more than the last timetable.
  const response = await fetch(dataUrl(path), { signal, priority: "low" });
  if (!response.ok) throw new DataError(`${path} returned HTTP ${response.status}`);
  return parseTimetable(await unpack(response), dayCount);
}
