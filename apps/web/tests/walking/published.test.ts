/** Checks on the walks that ship with the app. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { walkManifestSchema } from "../../src/domain/contracts";
import { mercator, ORIGIN } from "../../src/features/mobility/data/timetable";
import { emptySnapshot } from "../../src/features/mobility/engine/evaluate";
import { parseRecords } from "../../src/features/population/data/records";
import {
  PresenceEvaluator,
  STATES,
  TRAVELLING,
} from "../../src/features/population/engine/presence";
import { parseRegion } from "../../src/features/walking/data/region";
import { WalkEvaluator } from "../../src/features/walking/engine/walks";
import { catalog, entity } from "../published";

const file = (name: string) => readFileSync(join(import.meta.dirname, "../../public/data", name));
const unpacked = (name: string) => new Uint8Array(gunzipSync(file(name))).buffer;
const manifest = walkManifestSchema.parse(JSON.parse(file("walks.json").toString()));
const records = parseRecords(unpacked("population.bin"));
const presence = new PresenceEvaluator(records);

const metre = 1 / (40_075_017 * Math.cos((47 * Math.PI) / 180));

describe.each(manifest.regions)("published walks in commune $number", (info) => {
  const region = parseRegion(unpacked(info.path), records);
  const evaluator = new WalkEvaluator(region, records);

  it("belong to the population and name a commune and a source", () => {
    expect(manifest.populationBuildId).toBe(records.buildId);
    expect(entity(`municipality:${info.number}`).name).toBeTruthy();
    const datasets = new Set(catalog.datasets.map(({ id }) => id));
    for (const id of manifest.datasetIds) expect(datasets).toContain(id);
    expect(region.walks.count).toBe(info.byStatus[0]);
  });

  it("lie around the place the list of communes leads to", () => {
    const { x, y } = mercator(...info.center);
    const shapes = region.ways.shapes;
    // Half the height of a small window at zoom 14.
    const reach = 1500 * metre;
    const near = Array.from(region.walks.way).filter((way) => {
      const row = shapes.first[way]!;
      return Math.hypot(shapes.x[row]! - x + ORIGIN.x, shapes.y[row]! - y + ORIGIN.y) < reach;
    });
    expect(near.length / region.walks.count).toBeGreaterThan(0.1);
  });

  it("agree with the pipeline at every checkpoint", () => {
    for (const { minute, walking } of info.checkpoints) {
      expect(evaluator.count(minute)).toBe(walking);
    }
  });

  it("only show people whom the population counts as on the way", () => {
    const zone = Array.from(records.zone.number).indexOf(info.number);
    const snapshot = emptySnapshot();
    for (const minute of [462, 735, 1050]) {
      evaluator.snapshot(minute, snapshot);
      const people = Array.from(
        snapshot.trip.subarray(0, snapshot.count),
        (trip) => records.trip.person[trip]!,
      );
      expect(new Set(people).size).toBe(people.length);
      const weight = people.reduce((sum, person) => sum + records.person.weight[person]!, 0);
      const onTheWay = presence.at(minute).residents[zone * STATES + TRAVELLING]!;
      expect(weight).toBeGreaterThan(0);
      expect(weight).toBeLessThanOrEqual(onTheWay);
    }
  });

  it("move without leaps and without broken numbers", () => {
    // 300 times faster than life, a frame is 5 seconds. Nobody runs.
    const step = 5 / 60;
    for (let walk = 0; walk < region.walks.count; walk += 7) {
      const trip = region.walks.trip[walk]!;
      const person = records.trip.person[trip]!;
      const departure = records.trip.departure[trip]!;
      const arrival = departure + records.trip.minutes[trip]!;
      let before = evaluator.locate(person, departure);
      for (let minute = departure + step; minute < arrival; minute += step) {
        const now = evaluator.locate(person, minute);
        if (now.state !== "walking" || before.state !== "walking") throw new Error("lost");
        const distance = Math.hypot(now.place.x - before.place.x, now.place.y - before.place.y);
        expect(distance / metre).toBeLessThan(1.65 * 5);
        before = now;
      }
    }
  });
});
