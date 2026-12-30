import { roadManifestSchema, type RoadManifest } from "../../../domain/contracts";
import { DataError, dataUrl, parseJson } from "../../../domain/load";
import type { PopulationRecords } from "../../population/data/records";

const FOLDER = "full/";

/**
 * What there is to know about the cars, with paths from the data folder. `null` when this copy of the
 * atlas has none: they are too large for the repository.
 */
export async function loadRoadManifest(
  population: PopulationRecords,
  signal: AbortSignal,
): Promise<RoadManifest | null> {
  const file = `${FOLDER}full.json`;
  const response = await fetch(dataUrl(file), { signal });
  // Some hosts answer with their start page instead of an error.
  const isJson = response.headers.get("content-type")?.includes("json") ?? false;
  if (response.status === 404 || (response.ok && !isJson)) return null;
  if (!response.ok) throw new DataError(`${file} returned HTTP ${response.status}`);
  const manifest = parseJson(file, roadManifestSchema, await response.json());
  if (manifest.populationBuildId !== population.buildId) {
    throw new DataError("the simulated cars belong to another build of the population");
  }
  return {
    ...manifest,
    networkPath: FOLDER + manifest.networkPath,
    delaysPath: FOLDER + manifest.delaysPath,
    hours: manifest.hours.map((hour) => ({
      ...hour,
      cars: FOLDER + hour.cars,
      use: FOLDER + hour.use,
    })),
    people: { ...manifest.people, path: FOLDER + manifest.people.path },
  };
}
