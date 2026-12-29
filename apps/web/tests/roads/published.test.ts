/** Checks on the drives that ship with the app. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { roadManifestSchema } from "../../src/domain/contracts";
import { mercator, ORIGIN } from "../../src/features/mobility/data/timetable";
import { emptySnapshot } from "../../src/features/mobility/engine/evaluate";
import { parseRecords } from "../../src/features/population/data/records";
import {
  PresenceEvaluator,
  STATES,
  TRAVELLING,
} from "../../src/features/population/engine/presence";
import { MINUTE_MS, parseRoads } from "../../src/features/roads/data/roads";
import { parseShard } from "../../src/features/roads/data/shard";
import { DriveEvaluator } from "../../src/features/roads/engine/drives";
import { catalog, entity } from "../published";

const file = (name: string) => readFileSync(join(import.meta.dirname, "../../public/data", name));
const unpacked = (name: string) => new Uint8Array(gunzipSync(file(name))).buffer;
const manifest = roadManifestSchema.parse(JSON.parse(file("roads.json").toString()));
const records = parseRecords(unpacked("population.bin"));
const roads = parseRoads(unpacked(manifest.path), records);
const evaluator = new DriveEvaluator(roads);
for (const info of manifest.shards) evaluator.add(parseShard(unpacked(info.path), roads, info));
const window = manifest.windowMinutes * MINUTE_MS;
const metre = 1 / (40_075_017 * Math.cos((47.4 * Math.PI) / 180));

describe("published drives", () => {
  it("belong to the population, a region and named sources", () => {
    expect(manifest.populationBuildId).toBe(records.buildId);
    for (const id of manifest.area) expect(entity(id).name).toBeTruthy();
    const datasets = new Map(catalog.datasets.map((dataset) => [dataset.id, dataset]));
    for (const id of manifest.datasetIds) expect(datasets.has(id)).toBe(true);
    expect(datasets.get(manifest.networkDatasetId)?.attribution).toContain("OpenStreetMap");
    expect(manifest.byStatus.reduce((sum, count) => sum + count, 0)).toBe(manifest.trips);
  });

  it("agree with the pipeline at every checkpoint", () => {
    const snapshot = emptySnapshot();
    for (const point of manifest.checkpoints) {
      const now = point.minute * MINUTE_MS;
      expect(evaluator.snapshot(now, "free", snapshot).driving).toBe(point.driving);
      expect(evaluator.early(now, "free")).toBe(point.early);
      let entries = 0;
      evaluator.forEachEntry(now - window, now, "free", () => entries++);
      expect(entries).toBe(point.entries);
      const kilometres = evaluator.metresBetween(0, now, "free") / 1000;
      expect(Math.abs(kilometres - point.vehicleKm)).toBeLessThan(0.02 + point.vehicleKm * 1e-5);
    }
  });

  it("only move people whom the population counts as on the way, once each", () => {
    const presence = new PresenceEvaluator(records);
    const before = presence.at(465).residents.slice();
    const snapshot = emptySnapshot();
    const zones = Array.from(records.zone.number).flatMap((number, zone) => {
      const commune = entity(`municipality:${number}`);
      return manifest.area.includes(commune.parentId ?? "") ? [zone] : [];
    });
    expect(zones).toHaveLength(manifest.communes);
    for (const minute of [465, 735, 1050]) {
      for (const run of ["free", "limited"] as const) {
        evaluator.snapshot(minute * MINUTE_MS, run, snapshot);
        const people = Array.from(
          snapshot.trip.subarray(0, snapshot.count),
          (journey) => records.trip.person[roads.journeys.trip[journey]!]!,
        );
        expect(new Set(people).size).toBe(people.length);
        const weight = people.reduce((sum, person) => sum + records.person.weight[person]!, 0);
        const { residents } = presence.at(minute);
        const travelling = zones.reduce(
          (sum, zone) => sum + residents[zone * STATES + TRAVELLING]!,
          0,
        );
        expect(weight).toBeGreaterThan(0);
        expect(weight).toBeLessThan(travelling);
      }
    }
    // Cars change nothing about the population.
    expect(presence.at(465).residents).toEqual(before);
  });

  it("stand still over midnight, all of them at home", () => {
    const snapshot = emptySnapshot();
    for (const minute of [0, 1439]) {
      expect(evaluator.snapshot(minute * MINUTE_MS, "limited", snapshot).driving).toBe(0);
    }
    for (let car = 0; car < roads.cars.count; car += 97) {
      const journeys = roads.cars.journey.subarray(
        roads.cars.first[car],
        roads.cars.first[car + 1],
      );
      const first = evaluator.locate(journeys[0]!, 0, "free")!.place;
      const last = evaluator.locate(journeys.at(-1)!, 1439 * MINUTE_MS, "free")!.place;
      expect(Math.hypot(first.x - last.x, first.y - last.y) / metre).toBeLessThan(0.5);
    }
  });

  it("move without leaps and never faster than a motorway allows", () => {
    // 60 times faster than life, a frame is one second. 120 km/h are 33 m.
    for (let journey = 0; journey < roads.journeys.count; journey += 211) {
      const { departure, arrival } = roads.journeys;
      let before = evaluator.locate(journey, departure[journey]!, "free")!;
      for (let now = departure[journey]! + 1000; now < arrival[journey]!; now += 1000) {
        const next = evaluator.locate(journey, now, "free")!;
        const distance = Math.hypot(next.place.x - before.place.x, next.place.y - before.place.y);
        expect(distance / metre).toBeLessThan(34);
        expect(next.metres).toBeGreaterThanOrEqual(before.metres);
        before = next;
      }
    }
  });

  it("begin near the place the panel leads to", () => {
    const { x, y } = mercator(...manifest.center);
    const near = Array.from({ length: roads.journeys.count }, (_, journey) => journey).filter(
      (journey) => {
        const { place } = evaluator.locate(journey, 0, "free")!;
        return Math.hypot(place.x + ORIGIN.x - x, place.y + ORIGIN.y - y) < 25_000 * metre;
      },
    );
    expect(near.length / roads.journeys.count).toBeGreaterThan(0.5);
  });

  it("compare the same cars in both runs", () => {
    const { comparison } = manifest;
    if (!comparison) throw new Error("no comparison");
    const { arrival, limitedArrival, planned } = roads.journeys;
    const extra = Array.from(arrival, (value, journey) => limitedArrival[journey]! - value);
    expect(extra.filter((value) => value > 0)).toHaveLength(comparison.journeysWaiting);
    expect(Math.max(...extra) / 1000).toBeGreaterThanOrEqual(comparison.longestWaitS);
    expect(limitedArrival.every((value, journey) => value <= planned[journey]!)).toBe(true);
    let most = 0;
    for (let minute = 300; minute < 1440; minute++) {
      for (const second of [0, 15, 30, 45]) {
        const now = minute * MINUTE_MS + second * 1000;
        for (const cars of evaluator.queues(comparison.outlets, now).values()) {
          most = Math.max(most, cars.length);
        }
      }
    }
    expect(most).toBe(comparison.mostWaiting);
  });
});
