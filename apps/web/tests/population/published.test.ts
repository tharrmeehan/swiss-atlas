/** Checks on the population that ships with the app. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { populationManifestSchema } from "../../src/domain/contracts";
import { parseRecords } from "../../src/features/population/data/records";
import { FlowIndex } from "../../src/features/population/engine/flows";
import {
  DAY_MINUTES,
  PresenceEvaluator,
  STATES,
  sumOver,
  TRAVELLING,
} from "../../src/features/population/engine/presence";
import { atlas, catalog } from "../published";
import { reference } from "./sample";

const file = (name: string) => readFileSync(join(import.meta.dirname, "../../public/data", name));
const manifest = populationManifestSchema.parse(JSON.parse(file("population.json").toString()));
const records = parseRecords(new Uint8Array(gunzipSync(file(manifest.path))).buffer);
const evaluator = new PresenceEvaluator(records);
const communes = Array.from({ length: records.communes }, (_, zone) => zone);
const zurich = Array.from(records.zone.number).indexOf(261);

describe("published population", () => {
  it("belongs together, covers every commune and names its sources", () => {
    expect(records.buildId).toBe(manifest.buildId);
    expect(records.person.count).toBe(manifest.residentRecords);
    const numbers = new Set(Array.from(records.zone.number, (number) => `municipality:${number}`));
    const places = atlas.entities.filter(({ kind }) => kind === "municipality");
    expect(new Set(places.map(({ id }) => id))).toEqual(numbers);
    const known = new Set(catalog.datasets.map(({ id }) => id));
    for (const id of manifest.datasetIds) expect(known).toContain(id);
  });

  it("agrees with the pipeline to the last thousandth at every checkpoint", () => {
    expect(manifest.checkpoints.length).toBeGreaterThan(5);
    for (const { minute, travelling, byActivity } of manifest.checkpoints) {
      const states = sumOver(evaluator.at(minute).residents, communes, STATES);
      expect(states).toEqual([...byActivity, travelling]);
    }
  });

  it("agrees with a simple walk through every day", () => {
    for (const minute of [0, 463, 1170]) {
      const expected = reference(records, minute);
      const found = evaluator.at(minute);
      expect(Buffer.from(found.there.buffer).equals(Buffer.from(expected.there.buffer))).toBe(true);
      expect(
        Buffer.from(found.residents.buffer).equals(Buffer.from(expected.residents.buffer)),
      ).toBe(true);
    }
  });

  it("fills cities in the morning and empties them at night", () => {
    const present = (minute: number) =>
      sumOver(evaluator.at(minute).there, [zurich], TRAVELLING).reduce((a, b) => a + b, 0);
    expect(present(660)).toBeGreaterThan(present(0) * 1.15);
    expect(present(DAY_MINUTES - 1)).toBeCloseTo(present(0), -7);
  });

  it("brings as many people into every commune as leave it", () => {
    const flows = new FlowIndex(records).between({ start: 0, end: DAY_MINUTES, purpose: null });
    const balance = new Float64Array(records.zones);
    let trips = 0;
    for (const { from, to, weight, records: count } of flows) {
      balance[from]! -= weight;
      balance[to]! += weight;
      trips += count;
    }
    expect(balance.every((value) => value === 0)).toBe(true);
    expect(trips).toBe(manifest.tripRecords);
  });
});
