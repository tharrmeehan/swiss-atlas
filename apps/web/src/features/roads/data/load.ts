import { unpack } from "../../../domain/container";
import {
  roadManifestSchema,
  type RoadManifest,
  type RoadShardInfo,
} from "../../../domain/contracts";
import { DataError, dataUrl, load } from "../../../domain/load";
import type { PopulationRecords } from "../../population/data/records";
import { parseRoads, type RoadRecords } from "./roads";
import { parseShard, type RouteShard } from "./shard";

export async function loadRoadManifest(
  records: PopulationRecords,
  signal: AbortSignal,
): Promise<RoadManifest> {
  const manifest = await load("roads.json", roadManifestSchema, signal);
  // Trip numbers of another build would put other people behind the wheel.
  if (manifest.populationBuildId !== records.buildId) {
    throw new DataError("roads.json belongs to another build of the population");
  }
  return manifest;
}

export async function loadRoads(
  manifest: RoadManifest,
  records: PopulationRecords,
  signal: AbortSignal,
): Promise<RoadRecords> {
  const roads = parseRoads(await body(manifest.path, signal), records);
  if (
    roads.buildId !== manifest.buildId ||
    roads.segments.count !== manifest.segments ||
    roads.journeys.count !== manifest.journeys ||
    roads.trips.count !== manifest.trips ||
    roads.cars.count !== manifest.cars
  ) {
    throw new DataError(`${manifest.path} differs from its manifest`);
  }
  return roads;
}

export async function loadShard(
  info: RoadShardInfo,
  roads: RoadRecords,
  signal: AbortSignal,
): Promise<RouteShard> {
  return parseShard(await body(info.path, signal), roads, info);
}

async function body(path: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const response = await fetch(dataUrl(path), { signal });
  if (!response.ok) throw new DataError(`${path} returned HTTP ${response.status}`);
  return unpack(response);
}
