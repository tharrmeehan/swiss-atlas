import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { News, Order, Progress } from "../../src/features/buildings/engine/streamer";
import {
  Buildings,
  type BuildingStage,
  type BuildingWish,
  type Runtime,
  type Window,
} from "../../src/features/buildings/model";
import type { LayerEvents } from "../../src/features/buildings/rendering/BuildingLayer";

const wish: BuildingWish = { on: true, quality: "balanced", theme: "light", quiet: false };

class FakeLayer {
  static all: FakeLayer[] = [];
  readonly events: LayerEvents;
  destroyed = false;
  opacity = 1;
  added: number[] = [];
  constructor(_theme: unknown, _preset: unknown, events: LayerEvents) {
    this.events = events;
    FakeLayer.all.push(this);
  }
  setTheme() {}
  setPreset() {}
  setFocus() {}
  setOpacity(value: number) {
    this.opacity = value;
  }
  add(id: number) {
    this.added.push(id);
  }
  show() {}
  drop() {}
  destroy() {
    this.destroyed = true;
  }
}

describe("buildings", () => {
  let zoom = 16;
  let move: (moving: boolean) => void = () => {};
  const placed: unknown[] = [];
  const stage: BuildingStage = {
    showBuildings: (layer) => placed.push(layer),
    window: (): Window => ({
      zoom,
      centre: [0.5, 0.35],
      corners: [
        [0.49, 0.34],
        [0.51, 0.34],
        [0.51, 0.36],
        [0.49, 0.36],
      ],
      pixel: 1e-8,
      halfDiagonal: 800,
    }),
    onWindow: (listener) => {
      move = listener;
      return () => {
        move = () => {};
      };
    },
  };
  let workers: {
    orders: Order[];
    closed: boolean;
    say: (news: News) => void;
    crash: () => void;
  }[] = [];
  const runtime = {
    Layer: FakeLayer as unknown as Runtime["Layer"],
    startWorker: ((say, crash) => {
      const worker = { orders: [] as Order[], closed: false, say, crash };
      workers.push(worker);
      return {
        order: (order) => worker.orders.push(order),
        close: () => {
          worker.closed = true;
        },
      };
    }) satisfies Runtime["startWorker"],
  };
  const load = vi.fn(() => Promise.resolve(runtime));
  const arrived = async () => {
    await vi.advanceTimersByTimeAsync(0);
  };
  /** About the latest view the worker was told of. */
  const progress = (change: Partial<Progress>): News => ({
    kind: "progress",
    turn: workers.at(-1)!.orders.findLast((order) => order.kind === "look")!.turn,
    pending: 0,
    failed: 0,
    meshes: 0,
    ...change,
  });
  const started = async () => {
    const buildings = new Buildings(load);
    buildings.attach(stage);
    buildings.wish(wish);
    await arrived();
    return { buildings, worker: workers.at(-1)!, layer: FakeLayer.all.at(-1)! };
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("Worker", vi.fn());
    zoom = 16;
    workers = [];
    placed.length = 0;
    FakeLayer.all = [];
    load.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("load nothing until they are wanted and the map is close enough", async () => {
    const buildings = new Buildings(load);
    buildings.attach(stage);
    zoom = 8;
    buildings.wish({ ...wish, on: false });
    move(false);
    expect(buildings.status()).toBe("off");
    buildings.wish(wish);
    await vi.advanceTimersByTimeAsync(1000);
    expect(buildings.status()).toBe("waiting-for-zoom");
    expect(load).not.toHaveBeenCalled();
    zoom = 16;
    move(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(buildings.status()).toBe("loading");
    expect(load).toHaveBeenCalledOnce();
    expect(workers[0]!.orders[0]).toMatchObject({ kind: "look" });
  });

  it("are only visible once they are on the screen", async () => {
    const { buildings, worker, layer } = await started();
    worker.say(progress({ pending: 3, meshes: 1 }));
    worker.say(progress({ meshes: 2 }));
    expect(buildings.status()).toBe("loading");
    layer.events.onDrawn(true);
    expect(buildings.status()).toBe("visible");
  });

  it("tell an empty place from a failure and from a part that is missing", async () => {
    const { buildings, worker, layer } = await started();
    worker.say(progress({}));
    expect(buildings.status()).toBe("empty");
    worker.say(progress({ failed: 2 }));
    expect(buildings.status()).toBe("unavailable");
    worker.say(progress({ failed: 1, meshes: 4 }));
    layer.events.onDrawn(true);
    expect(buildings.status()).toBe("partial");
    buildings.retry();
    // What is there stays. Only the rest is asked for again.
    expect(worker.orders.some(({ kind }) => kind === "retry")).toBe(true);
    expect(layer.destroyed).toBe(false);
  });

  it("do not judge a new view by the answer for the old one", async () => {
    const { buildings, worker, layer } = await started();
    worker.say(progress({ meshes: 2 }));
    layer.events.onDrawn(true);
    const old = progress({ failed: 3 });
    move(false);
    await vi.advanceTimersByTimeAsync(500);
    worker.say(old);
    expect(buildings.status()).toBe("visible");
  });

  it("can be tried again at a zoom that only keeps them", async () => {
    const { buildings, worker } = await started();
    worker.say({ kind: "problem", problem: "unreachable" });
    zoom = 14.8;
    buildings.retry();
    await arrived();
    expect(buildings.status()).toBe("loading");
    expect(workers).toHaveLength(2);
  });

  it("go at once, and a late answer does not bring them back", async () => {
    const { buildings, worker, layer } = await started();
    layer.events.onDrawn(true);
    buildings.wish({ ...wish, on: false });
    expect(buildings.status()).toBe("off");
    expect([worker.closed, layer.destroyed, placed.at(-1)]).toEqual([true, true, null]);
    worker.say(progress({ meshes: 5 }));
    layer.events.onDrawn(true);
    worker.crash();
    expect(buildings.status()).toBe("off");
  });

  it("start once when switched on, off and on before their code has arrived", async () => {
    const buildings = new Buildings(load);
    buildings.attach(stage);
    for (const on of [true, false, true, false, true]) buildings.wish({ ...wish, on });
    await vi.advanceTimersByTimeAsync(1000);
    expect(workers).toHaveLength(1);
    expect(FakeLayer.all).toHaveLength(1);
    expect(placed).toEqual([FakeLayer.all[0]]);
  });

  it("rest when the map shows the country, and say so", async () => {
    const { buildings, worker, layer } = await started();
    layer.events.onDrawn(true);
    zoom = 9;
    move(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(worker.orders.at(-1)).toEqual({ kind: "rest" });
    expect(buildings.status()).toBe("waiting-for-zoom");
    worker.say(progress({ meshes: 5 }));
    expect(buildings.status()).toBe("waiting-for-zoom");
  });

  it("plan a few times a second while the map moves, and once more when it stops", async () => {
    const { worker } = await started();
    const before = worker.orders.length;
    for (let frame = 0; frame < 60; frame++) {
      move(true);
      await vi.advanceTimersByTimeAsync(16);
    }
    move(false);
    await vi.advanceTimersByTimeAsync(500);
    const looks = worker.orders.slice(before) as Extract<Order, { kind: "look" }>[];
    expect(looks.length).toBeLessThan(9);
    expect(looks[0]!.limits.requests).toBeLessThan(looks.at(-1)!.limits.requests);
  });

  it("step back during an analysis and return afterwards", async () => {
    const { buildings, layer } = await started();
    buildings.wish({ ...wish, quiet: true });
    expect(layer.opacity).toBeLessThan(0.6);
    buildings.wish(wish);
    expect(layer.opacity).toBe(1);
  });

  it("start anew after a crash, but only when asked to", async () => {
    const { buildings, worker } = await started();
    worker.crash();
    expect(buildings.status()).toBe("unavailable");
    move(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(workers).toHaveLength(1);
    buildings.retry();
    await arrived();
    expect(workers).toHaveLength(2);
    expect(buildings.status()).toBe("loading");
  });

  it("start anew when the graphics card has forgotten them", async () => {
    const { layer, worker } = await started();
    layer.events.onLost();
    await vi.advanceTimersByTimeAsync(10);
    expect([layer.destroyed, worker.closed]).toEqual([true, true]);
    expect(FakeLayer.all).toHaveLength(2);
  });

  it("report code that could not be loaded, and a browser without workers", async () => {
    const buildings = new Buildings(() => Promise.reject(new Error("offline")));
    buildings.attach(stage);
    buildings.wish(wish);
    await arrived();
    expect(buildings.status()).toBe("unavailable");
    vi.stubGlobal("Worker", undefined);
    const other = new Buildings(load);
    other.attach(stage);
    other.wish(wish);
    expect(other.status()).toBe("unsupported");
    expect(load).not.toHaveBeenCalled();
  });

  it("survive the map going away and a new one", async () => {
    const { buildings, worker } = await started();
    buildings.attach(null);
    expect(worker.closed).toBe(true);
    buildings.attach(stage);
    await arrived();
    expect(workers).toHaveLength(2);
  });
});
