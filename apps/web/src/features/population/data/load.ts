import { unpack } from "../../../domain/container";
import {
  populationManifestSchema,
  type PopulationManifest,
  type RoadPeople,
} from "../../../domain/contracts";
import { DataError, dataUrl, load } from "../../../domain/load";
import { parseCommune, parseRecords, type CommuneRecords, type PopulationRecords } from "./records";

export function loadPopulationManifest(signal: AbortSignal): Promise<PopulationManifest> {
  return load("population.json", populationManifestSchema, signal);
}

export async function loadRecords(
  manifest: PopulationManifest,
  signal: AbortSignal,
): Promise<PopulationRecords> {
  const response = await fetch(dataUrl(manifest.path), { signal });
  if (!response.ok) throw new DataError(`${manifest.path} returned HTTP ${response.status}`);
  const records = parseRecords(await unpack(response));
  // Two files from different builds would show other people under the same numbers.
  if (records.buildId !== manifest.buildId) {
    throw new DataError(`${manifest.path} belongs to another build of the population`);
  }
  if (
    records.household.count !== manifest.householdRecords ||
    records.person.count !== manifest.residentRecords ||
    records.trip.count !== manifest.tripRecords
  )
    throw new DataError("Population record counts differ from the manifest");
  return records;
}

/** Everybody of one commune. One file holds the whole country, so only a part of it is asked for. */
export async function loadCommune(
  people: RoadPeople,
  buildId: string,
  zone: number,
  signal: AbortSignal,
): Promise<CommuneRecords> {
  const [from, to] = [people.offsets[zone]!, people.offsets[zone + 1]!];
  const response = await fetch(dataUrl(people.path), {
    signal,
    headers: { Range: `bytes=${from}-${to - 1}` },
  });
  if (!response.ok) throw new DataError(`${people.path} returned HTTP ${response.status}`);
  // A host without byte ranges sends everything.
  const part =
    response.status === 206
      ? response
      : new Response((await response.arrayBuffer()).slice(from, to));
  return parseCommune(await unpack(part), buildId, zone, people.firstPerson[zone]!);
}
