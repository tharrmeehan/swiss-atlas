import { describe, expect, it } from "vitest";
import type { EmissionRegister } from "../../src/domain/contracts";
import { summarizeAccess, verdict } from "../../src/features/impact/engine/access";
import type { PairedTrip, ReachData, TravelLeg } from "../../src/features/impact/engine/dataset";
import { buildLedger, summarizeFootprint } from "../../src/features/impact/engine/footprint";
import { NEVER } from "../../src/features/impact/engine/reach";
import {
  nearestRank,
  periodOf,
  select,
  summarizeTravelers,
} from "../../src/features/impact/engine/travelers";

const trip = (demandId: string, change: Partial<PairedTrip> = {}): PairedTrip => ({
  demandId,
  person: demandId,
  originId: "A",
  destination: "D",
  plannedMinute: 480,
  beforeMode: "rail",
  afterMode: "rail",
  outcome: "completed",
  changed: false,
  beforeArrival: 0,
  afterArrival: 0,
  before: [],
  after: [],
  ...change,
});

const bare = (outcome: PairedTrip["outcome"], demandId: string): PairedTrip => {
  const { beforeArrival, afterArrival, ...rest } = trip(demandId, { outcome, changed: true });
  return {
    ...rest,
    ...(outcome === "lost" || outcome === "removed" ? { beforeArrival: beforeArrival! } : {}),
    ...(outcome === "gained" ? { afterArrival: afterArrival! } : {}),
  };
};

describe("trips", () => {
  it("keep gained, removed and incomplete ones out of the rates of the others", () => {
    const summary = summarizeTravelers([
      trip("1"),
      bare("lost", "2"),
      bare("gained", "3"),
      bare("removed", "4"),
      { ...bare("incomplete", "5"), changed: false },
    ]);
    expect(summary).toMatchObject({
      trips: 5,
      completed: 1,
      lost: 1,
      gained: 1,
      removed: 1,
      incomplete: 1,
      coverage: { numerator: 4, denominator: 4 },
      lossRate: { numerator: 1, denominator: 2 },
      // Whoever stays at home by definition of the scenario is not affected by it.
      people: 2,
      delay: { count: 1, median: 0 },
    });
  });

  it("count trips of the baseline that the scenario takes out as completed before", () => {
    const summary = summarizeTravelers([trip("1"), bare("removed", "2"), bare("gained", "3")]);
    expect(summary).toMatchObject({ before: 2, after: 2, removed: 1 });
  });

  it("count a person with two changed trips once", () => {
    const changed = { changed: true, person: "P", afterArrival: 60_000 };
    expect(summarizeTravelers([trip("1", changed), trip("2", changed)]).people).toBe(1);
  });

  it("have no delay and an empty denominator in an empty group", () => {
    const summary = summarizeTravelers([]);
    expect(summary).not.toHaveProperty("delay");
    expect(summary.lossRate).toEqual({ numerator: 0, denominator: 0 });
  });

  it("stay in the group of their baseline", () => {
    const switched = trip("1", { afterMode: "bus" });
    expect(select([switched], { mode: "rail" })).toHaveLength(1);
    expect(select([switched], { mode: "bus" })).toHaveLength(0);
    expect([359, 360, 539, 540, 1140, 1600].map(periodOf)).toEqual([
      "night",
      "morning",
      "morning",
      "day",
      "late",
      "late",
    ]);
  });

  it("use the nearest rank", () => {
    const values = Array.from({ length: 20 }, (_, index) => index + 1);
    expect(nearestRank(values, 0.5)).toBe(10);
    expect(nearestRank(values, 0.95)).toBe(19);
    expect(nearestRank([7], 0.95)).toBe(7);
    expect(nearestRank([], 0.5)).toBeUndefined();
  });
});

describe("reach", () => {
  const place = (id: string) => ({ id, name: id });
  const reach = (before: [number, number][], after: [number, number][]): ReachData => ({
    origins: [place("A")],
    destinations: before.map((_, index) => place(`D${index}`)),
    before: table(before),
    after: table(after),
  });
  const table = (cells: [number, number][]) => ({
    seconds: Int32Array.from(cells, ([seconds]) => seconds),
    proven: Int32Array.from(cells, ([, proven]) => proven),
  });

  it("trusts an arrival that was found before the search stopped", () => {
    // Stopped after 20 minutes: 15 are decided, 30 are only for what was found.
    const cells = table([
      [1500, 1200],
      [NEVER, 1200],
    ]);
    expect([0, 1].map((cell) => verdict(cells, cell, 15))).toEqual(["out", "out"]);
    expect([0, 1].map((cell) => verdict(cells, cell, 30))).toEqual(["in", "unknown"]);
  });

  it("includes the exact threshold and excludes one second more", () => {
    const data = reach([[1800, 3600]], [[1801, 3600]]);
    expect(summarizeAccess(data, 0, 30)).toMatchObject({ before: 1, after: 0, lost: 1 });
  });

  it("never falls with a larger budget when everything is known", () => {
    const cells: [number, number][] = [100, 900, 901, 1800, 2700, 3600, NEVER].map((s) => [
      s,
      9999,
    ]);
    const counts = ([15, 30, 45, 60] as const).map(
      (budget) => summarizeAccess(reach(cells, cells), 0, budget).before,
    );
    expect(counts).toEqual([2, 4, 5, 6]);
  });

  it("is unavailable, not zero, when nothing is comparable", () => {
    const summary = summarizeAccess(reach([[900, 3600]], [[NEVER, 0]]), 0, 30);
    expect(summary).toMatchObject({ eligible: 1, comparable: 0, unknown: 1 });
    expect(summary).not.toHaveProperty("before");
    expect(summary).not.toHaveProperty("change");
  });

  it("does not count the origin as its own destination", () => {
    const data = { ...reach([[0, 3600]], [[0, 3600]]), destinations: [place("A")] };
    expect(summarizeAccess(data, 0, 30).eligible).toBe(0);
  });
});

describe("grams", () => {
  const factor = (mode: "rail" | "bus", basis: "passenger_km" | "vehicle_km", grams: number) => ({
    id: mode,
    datasetId: "t",
    datasetVersion: "1",
    publisher: "t",
    sourceUrl: "https://example.org",
    license: "t",
    licenseUrl: "https://example.org",
    geography: "",
    referenceYear: 2030,
    mode,
    vehicleClass: "",
    basis,
    gramsPerKm: grams,
    unit: "",
    boundary: "b",
    gases: "",
    occupancy: "",
    classification: "synthetic" as const,
    inputs: [],
    transformation: "",
    limitations: [],
  });
  const register: EmissionRegister = {
    schemaVersion: "1.0",
    boundary: { id: "b", label: "", includes: [], excludes: [] },
    factors: [factor("rail", "passenger_km", 40), factor("bus", "vehicle_km", 180)],
  };
  const leg = (mode: string, ...segments: TravelLeg["segments"]): TravelLeg => ({
    label: "",
    mode,
    segments,
  });
  const gapOf = (travel: TravelLeg) =>
    buildLedger([trip("1", { before: [travel] })], register).trips[0]!.before[0]!;

  it("split a vehicle over the people aboard and count it once", () => {
    const shared = leg("bus", { id: "s", metres: 10_000, occupants: 2 });
    const rail = leg("rail", { id: "r", metres: 1000 });
    const ledger = buildLedger(
      [
        trip("1", { before: [rail], after: [shared] }),
        trip("2", { before: [rail], after: [shared] }),
      ],
      register,
    );
    expect(ledger.trips.map(({ grams }) => grams?.after)).toEqual([900, 900]);
    expect(ledger.vehicles).toEqual({ before: 0, after: 1800 });
    // A filter chooses among finished shares, so half the people carry half the vehicle.
    expect(summarizeFootprint(ledger.trips.slice(0, 1)).total?.after).toBe(900);
  });

  it("split every segment by its own load", () => {
    const travel = leg(
      "bus",
      { id: "s1", metres: 1000, occupants: 1 },
      { id: "s2", metres: 1000, occupants: 3 },
    );
    expect(gapOf(travel).grams).toBeCloseTo(180 + 60);
  });

  it("do not divide a factor per passenger again", () => {
    expect(gapOf(leg("rail", { id: "r", metres: 1000, occupants: 4 })).grams).toBe(40);
  });

  it("are missing, with the reason, when an input is", () => {
    expect(gapOf(leg("bus", { id: "s", metres: 1000 }))).toMatchObject({
      gap: "unknown_occupancy",
      knownMetres: 1000,
    });
    expect(gapOf(leg("tram", { id: "s", metres: 1000 }))).toMatchObject({ gap: "no_factor" });
    const partial = gapOf(leg("rail", { id: "a", metres: 1000 }, { id: "b" }));
    expect(partial).toMatchObject({ gap: "no_distance", knownMetres: 1000, missing: 1 });
    expect(partial).not.toHaveProperty("grams");
  });

  it("keep known legs of an incomplete pair apart from the footprint", () => {
    const rail = leg("rail", { id: "r", metres: 1000 });
    const tram = leg("tram", { id: "t", metres: 1000 });
    const { trips } = buildLedger([trip("1", { before: [rail], after: [rail, tram] })], register);
    const summary = summarizeFootprint(trips);
    expect(summary).not.toHaveProperty("total");
    expect(summary.partial).toEqual({ before: 40, after: 40 });
    expect(summary.metres).toEqual({ before: 0, after: 0 });
  });

  it("ignore a trip that is lost, so that staying behind is no saving", () => {
    const rail = leg("rail", { id: "r", metres: 1000 });
    const lost = { ...bare("lost", "1"), before: [rail] };
    const summary = summarizeFootprint(buildLedger([lost], register).trips);
    expect(summary).not.toHaveProperty("total");
    expect(summary.outcomes.lost).toBe(1);
  });

  it("never use a factor of another boundary", () => {
    const other = { ...factor("rail", "passenger_km", 40), boundary: "life-cycle" };
    const { trips } = buildLedger([trip("1", { before: [leg("rail", { id: "r", metres: 1 })] })], {
      ...register,
      factors: [other],
    });
    expect(trips[0]!.before[0]!.gap).toBe("no_factor");
  });
});
