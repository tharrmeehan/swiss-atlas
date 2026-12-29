/** Checks on the timetable files that ship with the app. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  colorRegistrySchema,
  TRANSIT_MODES,
  transitManifestSchema,
  type TransitMode,
} from "../../src/domain/contracts";
import { serviceGroup } from "../../src/features/mobility/categories";
import { LineColors } from "../../src/features/mobility/data/colors";
import { Encoding } from "../../src/features/mobility/encoding";
import { parseTimetable, type Timetable } from "../../src/features/mobility/data/timetable";
import { StopIndex } from "../../src/features/mobility/engine/board";
import { emptySnapshot, Evaluator } from "../../src/features/mobility/engine/evaluate";
import { ServiceCalendar } from "../../src/features/mobility/engine/time";
import { atlas, catalog } from "../published";

const file = (name: string) => readFileSync(join(import.meta.dirname, "../../public/data", name));
const manifest = transitManifestSchema.parse(JSON.parse(file("transit.json").toString()));
const calendar = new ServiceCalendar(manifest.timezone, manifest.firstDate, manifest.lastDate);
const timetables = Object.fromEntries(
  manifest.modes.map(({ mode, path }) => {
    const bytes = new Uint8Array(gunzipSync(file(path)));
    return [mode, parseTimetable(bytes.buffer, calendar.dayCount)];
  }),
) as Record<TransitMode, Timetable>;
const day = calendar.dayIndex("2027-01-13")!;

describe("published timetable", () => {
  it("has every mode, and names its sources in the catalog", () => {
    expect(manifest.modes.map(({ mode }) => mode)).toEqual([...TRANSIT_MODES]);
    const known = new Set(catalog.datasets.map(({ id }) => id));
    for (const id of [
      manifest.datasetId,
      ...manifest.modes.flatMap((mode) => mode.pathDatasetIds),
    ]) {
      expect(known).toContain(id);
    }
  });

  it("puts every vehicle in or near Switzerland, at any time of day", () => {
    for (const timetable of Object.values(timetables)) {
      const engine = new Evaluator(timetable, calendar, manifest.latestMinute);
      const snapshot = emptySnapshot();
      for (let hour = 0; hour < 24; hour += 3) {
        const totals = engine.snapshot(calendar.at(day, hour, 17), snapshot);
        expect(totals.moving + totals.standing).toBe(snapshot.count);
        for (let row = 0; row < snapshot.count; row++) {
          expect(Math.abs(snapshot.x[row]!)).toBeLessThan(0.0075);
          expect(Math.abs(snapshot.y[row]!)).toBeLessThan(0.006);
          expect(Number.isFinite(snapshot.heading[row]!)).toBe(true);
        }
      }
    }
  });

  it("moves trains at speeds trains have", () => {
    const engine = new Evaluator(timetables.rail, calendar, manifest.latestMinute);
    const [before, after] = [emptySnapshot(), emptySnapshot()];
    const start = calendar.at(day, 8, 0);
    engine.snapshot(start, before);
    engine.snapshot(start + 10_000, after);
    const places = new Map(
      Array.from({ length: before.count }, (_, row) => [
        `${before.trip[row]}/${before.day[row]}`,
        row,
      ]),
    );
    const metres = 40_075_017 * Math.cos((46.8 * Math.PI) / 180);
    const speeds = Array.from({ length: after.count }, (_, row) => {
      const old = places.get(`${after.trip[row]}/${after.day[row]}`);
      if (old === undefined) return 0;
      const way = Math.hypot(after.x[row]! - before.x[old]!, after.y[row]! - before.y[old]!);
      return ((way * metres) / 10) * 3.6;
    }).sort((a, b) => a - b);
    expect(speeds.length).toBeGreaterThan(500);
    const share = (part: number) => speeds[Math.floor(speeds.length * part)];
    expect(share(0.5)).toBeGreaterThan(20);
    // Times are whole minutes. A leg of three kilometres can therefore look faster than it is, but
    // that has to stay rare. The top speed in the Swiss timetable is 200 km/h.
    expect(share(0.99)).toBeLessThan(200);
    expect(share(0.999)).toBeLessThan(300);
  });

  it("serves the railway stations of the atlas under the same number", () => {
    const index = new StopIndex(timetables.rail);
    const stations = atlas.entities.filter(({ kind }) => kind === "station");
    const served = stations.filter(({ officialCode }) => index.serves(Number(officialCode)));
    expect(served.length / stations.length).toBeGreaterThan(0.9);
    const board = index.next(8503000, "departures", calendar, calendar.at(day, 7, 42), 3_600_000);
    expect(board.length).toBeGreaterThan(60);
    expect(board.some(({ route }) => route.name.startsWith("IC"))).toBe(true);
  });
});

describe("published line colours", () => {
  const lines = new LineColors(
    colorRegistrySchema.parse(JSON.parse(file("colors.json").toString())),
  );

  it("belong to the timetable and know every route of it", () => {
    expect(lines.registry.feedVersion).toBe(manifest.feedVersion);
    for (const { mode, routes, agencies } of Object.values(timetables)) {
      for (const route of routes) {
        const line = lines.line(route.id);
        expect(line).toMatchObject({ mode, label: route.name, agency: agencies[route.agency] });
      }
    }
  });

  it("name their sources in the catalog", () => {
    const known = new Set(catalog.datasets.map(({ id }) => id));
    for (const { color } of lines.registry.lines)
      if (color) expect(known).toContain(color.datasetId);
    for (const { datasetId } of lines.registry.sources) expect(known).toContain(datasetId);
  });

  it("reach the map unchanged", () => {
    const encoding = new Encoding("line", lines, "dark");
    const tram4 = timetables.tram.routes.find(
      ({ name, agency }) =>
        name === "4" && timetables.tram.agencies[agency] === "Verkehrsbetriebe Zürich",
    )!;
    // Read by hand from routes.txt of the ZVV: 11296F on it FFFFFF.
    expect(encoding.paint(tram4, "tram")).toMatchObject({ fill: "#11296f", text: "#ffffff" });
    const row = timetables.tram.routes.indexOf(tram4);
    expect(encoding.fills(timetables.tram)[row * 2]).toBe(0x11296f);
  });

  it("sort every category of the timetable into a group", () => {
    const special = new Set(["EXT", "AG", "ZUG"]);
    const codes = new Set(
      Object.values(timetables).flatMap(({ routes }) => routes.map((r) => r.category)),
    );
    const unknown = [...codes].filter(
      (code) => serviceGroup(code) === "other" && !special.has(code),
    );
    expect(unknown).toEqual([]);
  });
});
