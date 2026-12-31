import { describe, expect, it } from "vitest";
import example from "../../src/features/impact/data/example.json";
import { parseImpact } from "../../src/features/impact/data/document";
import {
  BUDGETS,
  cellOf,
  changeOf,
  summarizeAccess,
  verdict,
} from "../../src/features/impact/engine/access";
import { buildLedger, summarizeFootprint } from "../../src/features/impact/engine/footprint";
import {
  footprintRows,
  reachRows,
  toCsv,
  toManifest,
  travelerRows,
} from "../../src/features/impact/engine/metrics";
import {
  modeChanges,
  select,
  summarizeTravelers,
} from "../../src/features/impact/engine/travelers";
import { FOOTPRINT, REACH_A, SWAP_B, TRAVELERS } from "./golden";

const data = parseImpact(example);
const { origins } = data.reach;
const ledger = buildLedger(data.trips, data.register);

/** A copy that a test may damage. */
const copy = () => structuredClone(example) as unknown as Record<string, never> & typeof example;

describe("the fictional example", () => {
  it.each(BUDGETS)("gives the expected reach within %i minutes", (budget) => {
    expect(summarizeAccess(data.reach, 0, budget)).toMatchObject(REACH_A[budget]);
  });

  it("shows both counts when a gain and a loss cancel out", () => {
    expect(summarizeAccess(data.reach, 1, 30)).toMatchObject(SWAP_B);
  });

  it("excludes a destination with an unknown connector from both runs", () => {
    const cell = cellOf(data.reach, 0, 4);
    expect(verdict(data.reach.before, cell, 30)).toBe("in");
    expect(changeOf(data.reach, cell, 30)).toBe("unknown");
  });

  it("gives the expected partition and distribution of trips", () => {
    const { delayMinutes, ...counts } = TRAVELERS;
    const summary = summarizeTravelers(data.trips);
    expect(summary).toMatchObject(counts);
    const { count, median, p95, net, positive } = summary.delay!;
    expect({
      count,
      median: median / 60,
      p95: p95 / 60,
      net: net / 60,
      positive: positive / 60,
    }).toEqual(delayMinutes);
  });

  it("does not add up people over origins", () => {
    const people = ["A", "B"].map(
      (originId) => summarizeTravelers(select(data.trips, { originId })).people,
    );
    // P1 starts at both, but only the trip from A changes.
    expect(people).toEqual([2, 1]);
    expect(modeChanges(data.trips)).toEqual([
      { before: "rail", after: "bus", trips: 1 },
      { before: "rail", after: "none", trips: 1 },
      { before: "rail", after: "rail", trips: 2 },
    ]);
  });

  it("gives the expected grams, for completed and fully known pairs only", () => {
    const summary = summarizeFootprint(ledger.trips);
    expect(summary).toMatchObject({
      completedPairs: FOOTPRINT.completedPairs,
      quantifiedPairs: FOOTPRINT.quantifiedPairs,
      total: FOOTPRINT.total,
      gaps: { no_factor: 1, no_distance: 0, unknown_occupancy: 0 },
    });
    expect(ledger.trips[0]!.grams).toEqual(FOOTPRINT.q1);
    expect(ledger.trips[2]!.grams).toEqual(FOOTPRINT.q3);
    expect(ledger.vehicles.after).toBe(FOOTPRINT.vehicle);
  });

  it("has no footprint without factors, which is not a footprint of zero", () => {
    const bare = buildLedger(data.trips, { ...data.register, factors: [] });
    const summary = summarizeFootprint(bare.trips);
    expect(summary.quantifiedPairs).toBe(0);
    expect(summary).not.toHaveProperty("total");
    const [all] = footprintRows(origins, bare, data.register, {});
    expect(all).toMatchObject({ before: undefined, after: undefined, change: undefined });
  });
});

describe("the export", () => {
  const cells = (text: string) => {
    const [head, ...lines] = text.trim().split("\n");
    const names = head!.split(",");
    return lines.map((line) => {
      const values = [...line.matchAll(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)].map(([, cell]) => cell!);
      return Object.fromEntries(names.map((name, index) => [name, values[index] ?? ""]));
    });
  };

  it("carries the numbers of the summaries, with sign and denominator", () => {
    const rows = cells(toCsv(data.experiment, "reach", reachRows(data.reach, 30), 30, {}));
    const row = rows.find((item) => item.origin_id === "A" && item.metric === "reachable");
    expect(row).toMatchObject({
      before: "2",
      after: "1",
      change: "-1",
      numerator: "4",
      denominator: "5",
      budget_min: "30",
      status: "available",
    });
    const trips = cells(
      toCsv(data.experiment, "travelers", travelerRows(origins, data.trips, {}), 30, {}),
    );
    const net = trips.find(
      (item) => item.origin_id === "all" && item.metric === "arrival_delay_net",
    );
    expect(net).toMatchObject({ change: "540", unit: "s", period: "all" });
  });

  it("marks what is unavailable and leaves the number out", () => {
    const rows = cells(
      toCsv(
        data.experiment,
        "travelers",
        travelerRows(origins, data.trips, { mode: "ferry" }),
        30,
        {
          mode: "ferry",
        },
      ),
    );
    expect(rows.find((item) => item.metric === "arrival_delay_median")).toMatchObject({
      status: "unavailable",
      change: "",
    });
  });

  it("claims no zero for an origin that cannot be compared", () => {
    const { before, after } = data.reach;
    const blind = {
      ...after,
      seconds: before.seconds.map(() => -1),
      proven: before.proven.map(() => 0),
    };
    const rows = reachRows({ ...data.reach, after: blind }, 30);
    const of = (metric: string) => rows.find((item) => item.metric === metric);
    expect([of("reachable")?.change, of("lost")?.after]).toEqual([undefined, undefined]);
    expect(of("unknown")?.after).toBe(5);
  });

  it("disarms formulas in names but not negative numbers", () => {
    const evil = { ...reachRows(data.reach, 30)[0]!, origin: "=HYPERLINK(1)", change: -3 };
    const [row] = cells(toCsv(data.experiment, "reach", [evil], 30, {}));
    expect(row).toMatchObject({ origin: "'=HYPERLINK(1)", change: "-3" });
  });

  it("names no person and no trip", () => {
    const text =
      toCsv(data.experiment, "travelers", travelerRows(origins, data.trips, {}), 30, {}) +
      toCsv(
        data.experiment,
        "footprint",
        footprintRows(origins, ledger, data.register, {}),
        30,
        {},
      ) +
      toManifest({ ...data, origins }, "footprint", 30, {}, []);
    for (const { demandId, person } of data.trips) {
      expect(text).not.toMatch(new RegExp(`\\b(${demandId}|${person})\\b`));
    }
    expect(JSON.parse(toManifest({ ...data, origins }, "reach", 30, {}, []))).toMatchObject({
      experiment: { id: "example-1" },
      filters: { budgetMinutes: 30 },
      destinations: ["D1", "D2", "D3", "D4", "D5"],
    });
  });
});

describe("reading a comparison", () => {
  it("names the place of a mistake", () => {
    const broken = copy();
    broken.probes[0]!.provenSeconds = -1;
    expect(() => parseImpact(broken)).toThrow(/probes\.0\.provenSeconds/);
    expect(() => parseImpact(null)).toThrow(/root/);
  });

  it("rejects duplicates, unknown places and contradictions", () => {
    const twice = copy();
    twice.trips.push(twice.trips[0]!);
    expect(() => parseImpact(twice)).toThrow(/Q1 is listed twice/);
    const elsewhere = copy();
    elsewhere.trips[0]!.originId = "Z";
    expect(() => parseImpact(elsewhere)).toThrow(/unknown place Z/);
    const contradiction = copy();
    contradiction.trips[0]!.outcome = "lost";
    expect(() => parseImpact(contradiction)).toThrow(/contradict/);
    const probe = copy();
    probe.probes.push(probe.probes[0]!);
    expect(() => parseImpact(probe)).toThrow(/listed twice/);
  });

  it("rejects another inventory and other factors", () => {
    const inventory = copy();
    inventory.experiment.inventory.count = 4;
    expect(() => parseImpact(inventory)).toThrow(/inventory/);
    const factors = copy();
    factors.experiment.factorIds = ["example-rail"];
    expect(() => parseImpact(factors)).toThrow(/other emission factors/);
    const boundary = copy();
    boundary.register.factors[0]!.boundary = "life-cycle";
    expect(() => parseImpact(boundary)).toThrow(/another boundary/);
    const version = copy();
    version.experiment.schemaVersion = "2.0";
    expect(() => parseImpact(version)).toThrow(/schemaVersion/);
  });
});
