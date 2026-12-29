/** Invented line colours for the invented timetable in `feed.ts`. */
import type { ColorRegistry, LineColor, TransitLine } from "../../src/domain/contracts";
import { LineColors } from "../../src/features/mobility/data/colors";

export const color = (change: Partial<LineColor> = {}): LineColor => ({
  background: "#1565a8",
  text: "#ffffff",
  datasetId: "zvv.timetable-2027",
  record: "x",
  authority: "official",
  matchedBy: "journey",
  scope: "line",
  ...change,
});

export const line = (route: string, change: Partial<TransitLine> = {}): TransitLine => ({
  id: `gtfs:${route}`,
  label: "S1",
  mode: "rail",
  category: "S",
  agency: "Testbahn",
  ends: ["Adorf", "Cestadt"],
  routes: [route],
  ...("color" in change ? {} : { gap: "not_published" }),
  ...change,
});

export function registry(lines: TransitLine[], change: Partial<ColorRegistry> = {}): LineColors {
  return new LineColors({
    schemaVersion: "1.0",
    timetableDatasetId: "ski.timetable-2027",
    feedVersion: "test",
    sources: [
      {
        datasetId: "zvv.timetable-2027",
        version: "2026-12-14",
        authority: "official",
        matchedBy: "journey",
        rank: 1,
        records: 2,
        recordsWithColor: 2,
        recordsWithText: 2,
        recordsUsed: 1,
        rejected: {},
      },
    ],
    lines,
    coverage: [
      { mode: "rail", authority: "official", lines: 1, routes: 1, trips: 25 },
      { mode: "rail", lines: 1, routes: 1, trips: 75 },
    ],
    ...change,
  });
}
