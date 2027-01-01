import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadDraco } from "../../src/features/buildings/engine/draco";
import { request, RequestError, type Net } from "../../src/features/buildings/engine/requests";
import {
  Streamer,
  type Limits,
  type News,
  type Progress,
} from "../../src/features/buildings/engine/streamer";
import {
  readTileset,
  select,
  type Content,
  type Library,
} from "../../src/features/buildings/engine/tileset";
import { inView, type View } from "../../src/features/buildings/engine/view";
import { TERRAIN_URL, TILESET_URL } from "../../src/features/buildings/source";
import { mercator } from "../../src/features/mobility/data/timetable";
import { HAMLET, placeAt, region, service } from "./fixture";

const wasm = readFileSync(
  createRequire(import.meta.url).resolve("draco3dgltf/draco_decoder_gltf.wasm"),
);
const draco = await loadDraco(Uint8Array.from(wasm).buffer);

const METRE = 1 / (40_075_017 * Math.cos((HAMLET.latitude * Math.PI) / 180));
const at = (east: number, north: number): [number, number] => {
  const { x, y } = mercator(...placeAt(east, north));
  return [x, y];
};
/** A window of a size in metres around a place. */
const view = (east = 0, north = 0, width = 800, height = 500): View => ({
  centre: at(east, north),
  corners: [
    at(east - width / 2, north + height / 2),
    at(east + width / 2, north + height / 2),
    at(east + width / 2, north - height / 2),
    at(east - width / 2, north - height / 2),
  ],
  reach: 2000 * METRE,
  pixel: METRE,
  margin: 20 * METRE,
});

describe("what the window shows", () => {
  const box = (east: number, north: number, size = 50) => {
    const [west, top] = at(east - size, north + size);
    const [right, bottom] = at(east + size, north - size);
    return [west, top, right, bottom] as const;
  };

  it("follows the trapezium of a tilted map", () => {
    const tilted: View = {
      ...view(),
      corners: [at(-900, 1200), at(900, 1200), at(200, -200), at(-200, -200)],
    };
    expect(inView(box(0, 0), tilted)).toBe(true);
    expect(inView(box(700, 1100), tilted)).toBe(true);
    // Inside the rectangle around it, but not in the window.
    expect(inView(box(700, -100), tilted)).toBe(false);
    expect(inView(box(-700, -100), tilted)).toBe(false);
  });

  it("does not depend on the direction of the corners and ends at the reach", () => {
    const turned = {
      ...view(),
      corners: [...view().corners].reverse() as unknown as View["corners"],
    };
    expect(inView(box(300, 100), turned)).toBe(true);
    expect(inView(box(600, 100), turned)).toBe(false);
    expect(inView(box(300, 100), { ...view(), reach: 200 * METRE })).toBe(false);
  });
});

describe("the manifest", () => {
  const volume = { region: region(-100, -100, 100, 100) };
  const root = { boundingVolume: volume, geometricError: 0 };
  const asset = { version: "1.0" };

  it.each<[string, unknown]>([
    ["nothing", null],
    ["an error page", { error: "not found" }],
    ["no extent", { asset, root: { geometricError: 0 } }],
    ["another version", { asset: { version: "0.0" }, root }],
    ["an unknown extension", { asset, root, extensionsRequired: ["3DTILES_x"] }],
    ["a content without an address", { asset, root: { ...root, content: {} } }],
    ["a short transform", { asset, root: { ...root, transform: [1, 2] } }],
  ])("is refused with %s", (_name, document) => {
    expect(() => readTileset(document, "https://a.example/v1/tileset.json", null)).toThrow();
  });

  it("gives addresses relative to itself, and transforms in the right order", () => {
    const scale = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1];
    const move = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1];
    const tile = readTileset(
      {
        asset,
        root: {
          ...root,
          transform: scale,
          children: [{ ...root, transform: move, content: { uri: "../b/c.b3dm?v=1" } }],
        },
      },
      "https://a.example/v1/x/tileset.json",
      null,
    );
    const content = tile.children[0]!.contents[0]!;
    expect(content).toMatchObject({ url: "https://a.example/v1/b/c.b3dm?v=1", kind: "mesh" });
    // First moved by the child, then scaled by the parent.
    expect(content.transform!.slice(12, 15)).toEqual([10, 12, 14]);
  });

  it("does not move a region by the transform", () => {
    const move = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1e6, 0, 0, 1];
    const plain = readTileset({ asset, root }, "https://a.example/t.json", null);
    const moved = readTileset(
      { asset, root: { ...root, transform: move } },
      "https://a.example/t.json",
      null,
    );
    expect(moved.bounds).toEqual(plain.bounds);
  });

  it("keeps a coarse tile until everything that replaces it is there", () => {
    const child = (uri: string, west: number) => ({
      boundingVolume: { region: region(west, -100, west + 100, 100) },
      geometricError: 0,
      content: { uri },
    });
    const tile = readTileset(
      {
        asset,
        root: {
          ...root,
          geometricError: 200,
          refine: "REPLACE",
          content: { uri: "coarse.b3dm" },
          children: [child("west.b3dm", -100), child("east.b3dm", 0)],
        },
      },
      "https://a.example/t.json",
      null,
    );
    const names = (items: readonly Content[]) => items.map(({ url }) => url.split("/").at(-1));
    const there = new Set<string>();
    const library: Library = {
      opened: () => undefined,
      ready: ({ url }) => there.has(url.split("/").at(-1)!),
    };
    const now = () => select(tile, view(), library, METRE);
    expect(names(now().missing).sort()).toEqual(["coarse.b3dm", "east.b3dm", "west.b3dm"]);
    there.add("coarse.b3dm");
    there.add("west.b3dm");
    expect(names(now().show)).toEqual(["coarse.b3dm"]);
    expect(names(now().missing)).toEqual(["east.b3dm"]);
    there.add("east.b3dm");
    expect(names(now().show)).toEqual(["west.b3dm", "east.b3dm"]);
    // From far away, the coarse tile is good enough.
    expect(names(select(tile, { ...view(), pixel: 20 * METRE }, library, METRE).show)).toEqual([
      "coarse.b3dm",
    ]);
  });
});

describe("requests", () => {
  const answers = (...list: (Response | Error)[]) => {
    const waits: number[] = [];
    let time = 0;
    const fetch = vi.fn((): Promise<Response> => {
      const next = list.shift();
      if (!next) throw new Error("asked too often");
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    });
    const net: Net = {
      fetch,
      random: () => 0.5,
      now: () => time,
      pause: { until: 0 },
      wait: (milliseconds, signal) => {
        signal.throwIfAborted();
        waits.push(milliseconds);
        time += milliseconds;
        return Promise.resolve();
      },
    };
    return { net, fetch, waits };
  };
  const ask = (net: Net, signal = new AbortController().signal) =>
    request(net, "https://a.example/x", signal);
  const failed = (status: number, headers = {}) => new Response(null, { status, headers });

  it("waits longer each time, and gives up after the third", async () => {
    const { net, waits } = answers(failed(503), new TypeError("offline"), failed(503));
    await expect(ask(net)).rejects.toMatchObject({ transient: true });
    expect(waits).toEqual([600, 1200]);
  });

  it("is as patient as the service asks for", async () => {
    const { net, waits } = answers(failed(429, { "Retry-After": "7" }), new Response("ok"));
    expect(new TextDecoder().decode(await ask(net))).toBe("ok");
    expect(waits).toEqual([7000]);
  });

  it("does not wait for minutes, and does not ask again either", async () => {
    const { net, fetch } = answers(failed(429, { "Retry-After": "600" }));
    await expect(ask(net)).rejects.toBeInstanceOf(RequestError);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("leaves the service alone for every file when it asked for a pause", async () => {
    const { net, fetch, waits } = answers(
      failed(429, { "Retry-After": "5" }),
      new Response("one"),
      new Response("two"),
      failed(503, { "Retry-After": "90" }),
    );
    let other: Promise<ArrayBuffer> | undefined;
    await ask({
      ...net,
      wait: (milliseconds, signal) => {
        // Somebody asks for another file during the pause.
        other ??= ask(net);
        return net.wait(milliseconds, signal);
      },
    });
    await other;
    expect(waits).toEqual([5000, 5000]);
    await expect(ask(net)).rejects.toThrow("503");
    await expect(ask(net)).rejects.toThrow("pause");
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("asks once for what is not there", async () => {
    const { net, fetch } = answers(failed(404));
    await expect(ask(net)).rejects.toMatchObject({ transient: false });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("stops when nobody waits any more", async () => {
    const stop = new AbortController();
    const { net, fetch } = answers(failed(503), new Response("late"));
    const waiting = ask(
      { ...net, wait: (_, signal) => (stop.abort(), net.wait(0, signal)) },
      stop.signal,
    );
    await expect(waiting).rejects.toThrow();
    expect(fetch).toHaveBeenCalledOnce();
  });
});

describe("streaming", () => {
  const limits: Limits = { requests: 4, triangles: 1_000_000, kept: 1_000_000 };
  /** Answers that wait until the test lets them go, by part of the address. */
  let deaf = false;
  let held: { part: string; go: () => void }[] = [];
  let hold: string[] = [];
  let broken: Record<string, number> = {};
  let asked: string[] = [];
  let news: News[] = [];
  let turn = 0;
  let streamer: Streamer;

  const net: Net = {
    random: () => 0,
    now: () => 0,
    pause: { until: 0 },
    wait: (_, signal) => {
      signal.throwIfAborted();
      return Promise.resolve();
    },
    fetch: async (url, { signal }) => {
      asked.push(url.split("?")[0]!);
      const part = hold.find((item) => url.includes(item));
      if (part) {
        await new Promise<void>((resolve, reject) => {
          held.push({ part, go: resolve });
          signal!.addEventListener("abort", () => {
            if (!deaf) reject(signal!.reason as Error);
          });
        });
      }
      const status = Object.entries(broken).find(([item]) => url.includes(item))?.[1];
      if (status) return new Response(null, { status });
      const body = service(url);
      return new Response(body, { status: body ? 200 : 404 });
    },
  };

  beforeEach(() => {
    [held, hold, broken, asked, news, turn] = [[], [], {}, [], [], 0];
    net.pause.until = 0;
    deaf = false;
    streamer = new Streamer({
      net,
      tileset: TILESET_URL,
      terrain: TERRAIN_URL,
      draco: () => Promise.resolve(draco),
      tell: (item) => news.push(item),
    });
  });
  afterEach(() => {
    streamer.order({ kind: "rest" });
  });

  const look = (window = view(), own = limits) => {
    streamer.order({ kind: "look", turn: ++turn, view: window, limits: own });
  };
  const progress = (): Progress | undefined =>
    news.findLast((item): item is Extract<News, { kind: "progress" }> => item.kind === "progress");
  const shown = () =>
    news.findLast((item): item is Extract<News, { kind: "show" }> => item.kind === "show")?.ids ??
    [];
  const meshes = () => news.filter(({ kind }) => kind === "mesh").length;
  const settled = (expected: Partial<Progress>) =>
    vi.waitFor(() => {
      expect(progress()).toMatchObject(expected);
    });
  const times = (name: string) => asked.filter((item) => item.endsWith(name)).length;

  it("finds both tiles through the nested manifest and its relative addresses", async () => {
    look();
    expect(progress()).toMatchObject({ pending: 1, meshes: 0 });
    await settled({ turn: 1, pending: 0, failed: 0, meshes: 2 });
    expect(shown()).toHaveLength(2);
    // Nothing twice, although both stand on the same tiles of the ground.
    expect(new Set(asked).size).toBe(asked.length);
    expect(asked.filter((url) => url.endsWith("/20300101/hamlet/11/east.b3dm"))).toHaveLength(1);
  });

  it("says that nothing is there only after the manifest said so", async () => {
    hold = ["hamlet/tileset"];
    look(view(2000, 2000));
    await vi.waitFor(() => {
      expect(held).toHaveLength(1);
    });
    expect(progress()).toMatchObject({ pending: 1 });
    held[0]!.go();
    await settled({ pending: 0, failed: 0, meshes: 0 });
    expect(times("west.b3dm")).toBe(0);
  });

  it("keeps the neighbour when one tile fails, and brings the other one later", async () => {
    broken = { "east.b3dm": 503 };
    look();
    await settled({ pending: 0, failed: 1, meshes: 1 });
    expect(times("east.b3dm")).toBe(3);
    look();
    await settled({ turn: 2, failed: 1 });
    // Another look is no reason to ask again. A visitor is.
    expect(times("east.b3dm")).toBe(3);
    broken = {};
    streamer.order({ kind: "retry" });
    await settled({ pending: 0, failed: 0, meshes: 2 });
    expect(times("west.b3dm")).toBe(1);
  });

  it("stops what the window no longer needs, and ignores it when it comes", async () => {
    hold = ["east.b3dm"];
    // The answer comes although nobody waits for it any more.
    deaf = true;
    look();
    await settled({ pending: 1, meshes: 1 });
    look(view(-500, 0, 800));
    await settled({ turn: 2, pending: 0 });
    held[0]!.go();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(meshes()).toBe(1);
  });

  it("rests far from the ground, and starts again where it was", async () => {
    look();
    await settled({ pending: 0, meshes: 2 });
    streamer.order({ kind: "rest" });
    expect(shown()).toEqual([]);
    expect(news.at(-1)).toMatchObject({ kind: "drop" });
    look();
    await settled({ turn: 2, pending: 0, meshes: 2 });
    // The manifests are still known.
    expect(times("tileset.json")).toBe(2);
  });

  it("can be stopped while it opens", async () => {
    hold = ["v1/tileset.json"];
    look();
    await vi.waitFor(() => {
      expect(held).toHaveLength(1);
    });
    streamer.order({ kind: "rest" });
    hold = [];
    look();
    await settled({ turn: 2, pending: 0, meshes: 2 });
    expect(news.some(({ kind }) => kind === "problem")).toBe(false);
  });

  it("draws the nearest buildings when there are too many", async () => {
    look(view(-120, 0), { ...limits, triangles: 100 });
    await settled({ pending: 0, meshes: 1 });
    expect(times("west.b3dm")).toBe(1);
    expect(times("east.b3dm")).toBe(0);
  });

  it("lets go of what was out of view for the longest time", async () => {
    look();
    await settled({ pending: 0, meshes: 2 });
    look(view(-500, 0, 800), { ...limits, kept: 100 });
    await settled({ turn: 2, pending: 0, meshes: 1 });
    expect(news.filter(({ kind }) => kind === "drop")).toHaveLength(1);
  });

  it.each([
    ["unreachable", "v1/tileset.json", 503],
    ["unreachable", "layer.json", 404],
  ] as const)("reports the service as %s when %s fails", async (problem, part, status) => {
    broken = { [part]: status };
    look();
    await vi.waitFor(() => {
      expect(news.at(-1)).toEqual({ kind: "problem", problem });
    });
    broken = {};
    streamer.order({ kind: "retry" });
    await settled({ pending: 0, meshes: 2 });
  });
});
