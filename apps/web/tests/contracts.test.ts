import { afterEach, describe, expect, it, vi } from "vitest";
import { entitySchema } from "../src/domain/contracts";
import { describe as describePlace } from "../src/domain/describe";
import { loadAtlas } from "../src/domain/load";
import { atlas, catalog, entity } from "./published";

const signal = new AbortController().signal;
const respond = (body: unknown, status = 200) =>
  vi.stubGlobal("fetch", () => Promise.resolve(Response.json(body, { status })));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("published data", () => {
  it("credits a dataset for every entity and layer", () => {
    const datasets = new Set(catalog.datasets.map((dataset) => dataset.id));
    expect(atlas.entities.filter((item) => !datasets.has(item.datasetId))).toEqual([]);
    expect(
      catalog.layers.flatMap((layer) => layer.datasetIds).filter((id) => !datasets.has(id)),
    ).toEqual([]);
  });

  it("nests stations in communes and cantons", () => {
    expect(atlas.canton(entity("station:8503000"))?.name).toBe("Zürich");
    expect(atlas.canton(entity("road:A1"))).toBeUndefined();
    expect(atlas.children("canton:1", "municipality")[0]?.name).toBe("Zürich");
  });

  it("tells lakes with the same name apart", () => {
    const lakes = atlas.entities.filter((item) => item.name === "Schwarzsee");
    expect(lakes.length).toBeGreaterThan(1);
    expect(new Set(lakes.map((lake) => describePlace(lake, atlas))).size).toBeGreaterThan(1);
  });

  it("leaves unpublished passenger counts out instead of using zero", () => {
    const stations = atlas.entities.filter((item) => item.kind === "station");
    expect(stations.some((station) => station.passengers === undefined)).toBe(true);
    expect(stations.some((station) => station.passengers?.perDay === 0)).toBe(false);
  });
});

describe("loading", () => {
  it("rejects data that breaks the contract and names the field", async () => {
    respond({ schemaVersion: "1.0", entities: [{ ...entity("canton:1"), bbox: [1, 2] }] });
    await expect(loadAtlas(signal)).rejects.toThrow(/index\.json.*entities\.0\.bbox/);
  });

  it("rejects an unknown schema version", async () => {
    respond({ schemaVersion: "2.0", entities: [] });
    await expect(loadAtlas(signal)).rejects.toThrow(/schemaVersion/);
  });

  it("reports a missing file", async () => {
    respond("", 404);
    await expect(loadAtlas(signal)).rejects.toThrow(/HTTP 404/);
  });

  it("fills defaults for optional fields only", () => {
    const parsed = entitySchema.parse({
      ...entity("canton:1"),
      aliases: undefined,
      population: undefined,
    });
    expect(parsed.aliases).toEqual([]);
    expect(parsed.population).toBeUndefined();
  });
});
