import { describe, expect, it } from "vitest";
import { normalise, prefixDistance, SearchIndex } from "../src/features/search/search";
import { atlas } from "./published";

const index = new SearchIndex(atlas);
const ids = (query: string) => index.search(query).map((result) => result.entity.id);

describe("search over the published index", () => {
  it.each([
    ["Zürich", "canton:1"],
    ["zurich", "canton:1"],
    ["Zuerich", "canton:1"],
    ["ZH", "canton:1"],
    ["BE", "canton:2"],
    ["Zürich HB", "station:8503000"],
    ["Bern", "canton:2"],
    ["biel bienne", "municipality:371"],
    ["Saint-Gall", "canton:17"],
    ["Coire", "municipality:3901"],
    ["A1", "road:A1"],
    ["Kleine Scheidegg", "station:8507374"],
  ])("finds %s", (query, expected) => {
    expect(ids(query)[0]).toBe(expected);
  });

  it("lists the city right after the canton of the same name", () => {
    expect(ids("Zürich").slice(0, 2)).toEqual(["canton:1", "municipality:261"]);
  });

  it("prefers names over obscure station codes", () => {
    // ZUER is the code of the small station Zürich Rehalp.
    expect(ids("zuer")[0]).toBe("canton:1");
  });

  it("prefers an official name over the same alternative name", () => {
    // Wikidata lists Ferrera as a label of Schmitten (GR).
    expect(index.search("Ferrera")[0]?.entity.name).toBe("Ferrera");
  });

  it.each([
    ["Genfersee", "Le Léman"],
    ["Lake Geneva", "Le Léman"],
    ["Lake Zurich", "Zürichsee"],
    ["Bodensee", "Bodensee"],
  ])("finds the lake %s", (query, name) => {
    expect(index.search(query)[0]?.entity.name).toBe(name);
  });

  it("says which alternative name matched", () => {
    expect(index.search("Ginevra")[0]?.matchedAlias).toBe("Ginevra");
    expect(index.search("Genève")[0]?.matchedAlias).toBeUndefined();
  });

  it("forgives a typing error, but only when nothing matches literally", () => {
    expect(ids("Lausane")).toContain("municipality:5586");
    expect(ids("Winterhtur")).toContain("municipality:230");
  });

  it("returns nothing for unknown places and blank input", () => {
    expect(ids("Atlantis")).toEqual([]);
    expect(ids("   ")).toEqual([]);
    expect(ids("!?")).toEqual([]);
  });
});

it("normalises accents and punctuation", () => {
  expect(normalise("  L'Abbaye–Orbe (VD) ")).toBe("l abbaye orbe vd");
  expect(normalise("Groß-Gäu")).toBe("gross gau");
});

it.each([
  ["lausanne", "lausane", 1],
  ["bern", "bern", 0],
  ["bern", "berx", 1],
  ["bern", "zzzz", 2],
])("prefix distance of %s and %s is %i (capped)", (key, needle, expected) => {
  expect(prefixDistance(key, needle, 1)).toBe(expected);
});
