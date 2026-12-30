/**
 * Checks the reader against the pipeline with real files: the whole country if it was built here, or
 * else the test extract. Neither is in the repository, so a fresh copy has nothing to check.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { roadManifestSchema } from "../../src/domain/contracts";
import { parseCommune, parseRecords } from "../../src/features/population/data/records";
import { describeResident, sampledRow } from "../../src/features/population/engine/person";
import { parseCars } from "../../src/features/roads/data/cars";
import { roadName } from "../../src/features/roads/data/names";
import { parseDelays, parseNetwork, parseUse } from "../../src/features/roads/data/network";
import { describeDrive } from "../../src/features/roads/engine/drive";
import { Fleet } from "../../src/features/roads/engine/fleet";

const FOLDERS = ["../../public/data", "../../../../data/work/fixture-out"].map((folder) =>
  join(import.meta.dirname, folder),
);
const EVERYWHERE = { left: -1, top: -1, right: 1, bottom: 1 };
const folder = FOLDERS.find((candidate) => existsSync(join(candidate, "full/full.json")));

describe.skipIf(folder === undefined)("the built cars", () => {
  const read = (name: string) => readFileSync(join(folder!, name));
  const unzip = (bytes: Uint8Array) => new Uint8Array(gunzipSync(bytes)).buffer;
  const load = () => {
    const manifest = roadManifestSchema.parse(JSON.parse(read("full/full.json").toString()));
    const network = parseNetwork(unzip(read(`full/${manifest.networkPath}`)));
    const delays = parseDelays(unzip(read(`full/${manifest.delaysPath}`)), network);
    const hour = (number: number) => {
      const info = manifest.hours.find((entry) => entry.hour === number);
      return info && parseCars(unzip(read(`full/${info.cars}`)), network, number);
    };
    return { manifest, network, delays, hour };
  };

  it("agree with the pipeline at every checkpoint, with and without jams", () => {
    const { manifest, network, delays, hour } = load();
    expect(network.segments).toBe(manifest.segments);
    expect(network.used).toBe(manifest.segmentsUsed);
    for (const point of manifest.checkpoints) {
      const now = point.minute * 60_000;
      const cars = hour(Math.floor(point.minute / 60));
      if (!cars) {
        expect(point.driving).toBe(0);
        continue;
      }
      const jams = new Fleet(network, delays, cars, "jams").frame(now, now, EVERYWHERE);
      expect(jams).toMatchObject({ driving: point.driving, waiting: point.waiting });
      expect(jams.driving).toBe(manifest.course[point.minute]);
      const free = new Fleet(network, delays, cars, "free").frame(now, now, EVERYWHERE);
      expect(free).toMatchObject({ driving: point.drivingFree, waiting: 0 });
    }
  }, 120_000);

  it("name real drivers who planned the trip", () => {
    const { manifest, network, delays, hour } = load();
    const records = parseRecords(unzip(read("population.bin")));
    const { offsets, firstPerson, path } = manifest.people;
    const people = read(`full/${path}`);
    const cars = hour(17)!;
    const use = parseUse(unzip(read("full/use-17.bin")), network, 17);
    for (let row = 0; row < cars.count; row += Math.ceil(cars.count / 200)) {
      const number = cars.person[row]!;
      const zone = firstPerson.findLastIndex((first) => first <= number);
      const commune = parseCommune(
        unzip(people.subarray(offsets[zone], offsets[zone + 1])),
        records.buildId,
        zone,
        firstPerson[zone]!,
      );
      const person = describeResident(commune, records, number)!;
      const trips = person.episodes.filter((episode) => episode.kind === "trip");
      expect(person.driven?.[cars.trip[row]!]).toBe(true);
      const drive = describeDrive(network, delays, cars, row, (segment) =>
        roadName(network, segment),
      );
      // Nobody leaves before the plan.
      expect(drive.start).toBeGreaterThanOrEqual(trips[cars.trip[row]!]!.start * 60_000);
      expect(drive.jams.arrival).toBeGreaterThanOrEqual(drive.free.arrival);
      const inHour = drive.jams.enter.findIndex((at) => at >= 17 * 3_600_000);
      if (inHour >= 0 && drive.jams.enter[inHour]! < 18 * 3_600_000) {
        expect(use[drive.edges[inHour]!]).toBeGreaterThan(0);
      }
    }
  }, 120_000);

  it("contain everybody the map shows", () => {
    const { manifest } = load();
    const records = parseRecords(unzip(read("population.bin")));
    const last = manifest.people.firstPerson.at(-1)!;
    for (let row = 0; row < records.household.count; row += 97) {
      const number = records.household.number[row]!;
      expect(number).toBeLessThan(last);
      expect(sampledRow(records, number)).toBe(records.household.firstPerson[row]);
    }
  });
});
