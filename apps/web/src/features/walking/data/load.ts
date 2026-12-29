import { unpack } from "../../../domain/container";
import {
  walkManifestSchema,
  type WalkManifest,
  type WalkRegionInfo,
} from "../../../domain/contracts";
import { DataError, dataUrl, load } from "../../../domain/load";
import type { PopulationRecords } from "../../population/data/records";
import { parseRegion, type WalkRegion } from "./region";

export async function loadWalkManifest(
  records: PopulationRecords,
  signal: AbortSignal,
): Promise<WalkManifest> {
  const manifest = await load("walks.json", walkManifestSchema, signal);
  // Trip numbers of another build would send other people along these ways.
  if (manifest.populationBuildId !== records.buildId) {
    throw new DataError("walks.json belongs to another build of the population");
  }
  return manifest;
}

export async function loadRegion(
  info: WalkRegionInfo,
  records: PopulationRecords,
  signal: AbortSignal,
): Promise<WalkRegion> {
  const response = await fetch(dataUrl(info.path), { signal });
  if (!response.ok) throw new DataError(`${info.path} returned HTTP ${response.status}`);
  const region = parseRegion(await unpack(response), records);
  if (region.commune !== info.number || region.trips.count !== info.localTrips) {
    throw new DataError(`${info.path} differs from its manifest`);
  }
  return region;
}
