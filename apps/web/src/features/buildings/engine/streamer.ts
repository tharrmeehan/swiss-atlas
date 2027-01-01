/**
 * Decides which buildings to load and keeps them, in the worker.
 *
 * There is one plan at a time. It is made anew whenever the view changes or something arrives, from
 * what is there by then. Work that no plan needs any more is stopped, and its late results are
 * dropped.
 */
import { readB3dm, UnsupportedContent } from "./b3dm";
import type { Draco } from "./draco";
import { latitudeOf, unitsPerMetre } from "./geodesy";
import { openTerrain, type Terrain } from "./ground";
import { centresOf, cornersOf, standOnMap, type BuildingMesh } from "./mesh";
import { request, RequestError, type Net } from "./requests";
import { readTileset, select, type Content, type Library, type Tile } from "./tileset";
import { distanceTo, type View } from "./view";

export type Limits = {
  /** Files on their way at the same time. */
  readonly requests: number;
  /** Triangles to draw at most. The farthest buildings are left out first. */
  readonly triangles: number;
  /** Triangles to keep at most, including those out of view. */
  readonly kept: number;
};

export type Problem = "unreachable" | "invalid" | "unsupported";

export type Progress = {
  /** The view this is about, as numbered by the page. */
  readonly turn: number;
  /** Files the view still waits for. */
  readonly pending: number;
  readonly failed: number;
  /** Buildings to draw: number of meshes that have any. */
  readonly meshes: number;
};

export type Order =
  | { readonly kind: "look"; readonly turn: number; readonly view: View; readonly limits: Limits }
  | { readonly kind: "rest" }
  | { readonly kind: "retry" };

export type News =
  | { readonly kind: "mesh"; readonly id: number; readonly mesh: BuildingMesh }
  | { readonly kind: "show"; readonly ids: readonly number[] }
  | { readonly kind: "drop"; readonly ids: readonly number[] }
  | ({ readonly kind: "progress" } & Progress)
  | { readonly kind: "problem"; readonly problem: Problem };

type Entry = {
  readonly id: number;
  state: "loading" | "ready" | "failed";
  readonly stop: AbortController;
  /** Of a manifest. */
  opened?: Tile;
  /** Of a mesh. None when it holds nothing that stands above the ground. */
  triangles: number;
  /** Plan that used it last. */
  used: number;
};

export type Service = {
  readonly net: Net;
  readonly tileset: string;
  readonly terrain: string;
  readonly draco: () => Promise<Draco>;
  readonly tell: (news: News) => void;
};

/** Until the first meshes are there, their size is a guess. Most are smaller. */
const USUAL_TRIANGLES = 8_000;
/** After so many failures in a row, the service is down or refuses. It is then left alone. */
const STRIKES = 8;
/** Manifests describe a part of the country each and take up to 30 MB. The rest are read again. */
const MANIFESTS = 6;

export class Streamer {
  readonly #service: Service;
  /** By address: a manifest that is read again describes the same files with new objects. */
  readonly #entries = new Map<string, Entry>();
  #opening: Promise<void> | null = null;
  #session = new AbortController();
  #opened: { root: Tile; terrain: Terrain; draco: Draco } | null = null;
  #problem = false;
  #look: Extract<Order, { kind: "look" }> | null = null;
  #plan = 0;
  #next = 0;
  #shown: readonly number[] = [];
  /** Failures since something last arrived. */
  #strikes = 0;

  constructor(service: Service) {
    this.#service = service;
  }

  order(order: Order): void {
    if (order.kind === "look") {
      this.#look = order;
      if (this.#opened) this.#advance();
      else if (!this.#problem) this.#start();
    } else if (order.kind === "rest") this.#rest();
    else {
      for (const [url, { state }] of this.#entries) {
        if (state === "failed") this.#entries.delete(url);
      }
      this.#problem = false;
      this.#strikes = 0;
      if (this.#opened) this.#advance();
      else if (this.#look) this.#start();
    }
  }

  /** Nothing is in view that needs buildings. What was learned from the manifests stays. */
  #rest(): void {
    this.#look = null;
    this.#strikes = 0;
    this.#session.abort();
    this.#session = new AbortController();
    this.#opening = null;
    const dropped: number[] = [];
    for (const [url, entry] of this.#entries) {
      if (entry.opened) continue;
      entry.stop.abort();
      if (entry.triangles > 0) dropped.push(entry.id);
      this.#entries.delete(url);
    }
    this.#show([]);
    if (dropped.length > 0) this.#service.tell({ kind: "drop", ids: dropped });
  }

  #start(): void {
    const { net, tileset, terrain, draco, tell } = this.#service;
    this.#report(1, 0, 0);
    if (this.#opening) return;
    const { signal } = this.#session;
    const open = async () => {
      const [root, ground, decoder] = await Promise.all([
        request(net, tileset, signal).then((file) => readManifest(file, tileset)),
        openTerrain(net, terrain, () => this.#session.signal),
        draco(),
      ]);
      if (signal.aborted) return;
      this.#opened = { root, terrain: ground, draco: decoder };
      this.#advance();
    };
    const opening = open()
      .catch((error: unknown) => {
        if (signal.aborted) return;
        this.#problem = true;
        tell({ kind: "problem", problem: problemOf(error) });
      })
      .finally(() => {
        if (this.#opening === opening) this.#opening = null;
      });
    this.#opening = opening;
  }

  #advance(): void {
    const look = this.#look;
    if (!look || !this.#opened) return;
    const { view, limits } = look;
    const plan = ++this.#plan;
    const metre = unitsPerMetre(latitudeOf(view.centre[1]));
    const library: Library = {
      opened: (content) => this.#entries.get(content.url)?.opened,
      ready: (content) => this.#entries.get(content.url)?.state === "ready",
    };
    const { show, missing, used } = select(this.#opened.root, view, library, metre);
    for (const [url, entry] of this.#entries) {
      if (used.has(url)) entry.used = plan;
      else if (entry.state === "loading") {
        entry.stop.abort();
        this.#entries.delete(url);
      } else if (entry.state === "failed") this.#entries.delete(url);
    }

    const [shown, wanted] = this.#withinLimits(show, missing, view, limits);
    let loading = 0;
    let failed = 0;
    const waiting: Content[] = [];
    for (const content of wanted) {
      const state = this.#entries.get(content.url)?.state;
      if (state === "loading") loading++;
      else if (state === "failed") failed++;
      else waiting.push(content);
    }
    if (this.#strikes >= STRIKES) failed += waiting.splice(0).length;
    for (const content of waiting.slice(0, Math.max(0, limits.requests - loading))) {
      this.#load(content);
    }
    this.#show(shown.map((content) => this.#entries.get(content.url)!.id));
    this.#forget(limits);
    this.#report(loading + waiting.length, failed, shown.length);
  }

  /** Nearest first, until there are as many triangles as the quality allows. */
  #withinLimits(
    show: readonly Content[],
    missing: readonly Content[],
    view: View,
    limits: Limits,
  ): [shown: readonly Content[], wanted: readonly Content[]] {
    const size = (content: Content) => this.#entries.get(content.url)?.triangles;
    const full = show.filter((content) => size(content)! > 0);
    const known = full.reduce((sum, content) => sum + size(content)!, 0);
    const usual = full.length > 0 ? known / full.length : USUAL_TRIANGLES;
    const meshes = missing.filter(({ kind }) => kind === "mesh");
    if (known + meshes.length * usual <= limits.triangles) return [full, missing];
    const near = [...full, ...meshes]
      .map((content) => ({ content, distance: distanceTo(content.bounds, view.centre) }))
      .sort((a, b) => a.distance - b.distance);
    let triangles = 0;
    const kept = new Set<Content>();
    for (const { content } of near) {
      triangles += size(content) ?? usual;
      if (triangles > limits.triangles && kept.size > 0) break;
      kept.add(content);
    }
    return [
      full.filter((content) => kept.has(content)),
      missing.filter((content) => content.kind === "manifest" || kept.has(content)),
    ];
  }

  #load(content: Content): void {
    const entry: Entry = {
      id: this.#next++,
      state: "loading",
      stop: new AbortController(),
      triangles: 0,
      used: this.#plan,
    };
    this.#entries.set(content.url, entry);
    const { signal } = entry.stop;
    const read = content.kind === "manifest" ? this.#readManifest : this.#readMesh;
    read(content, entry, signal)
      .then(
        () => "ready" as const,
        () => "failed" as const,
      )
      .then((state) => {
        // Nobody waits for it any more, or it was asked for again meanwhile.
        if (signal.aborted) return;
        entry.state = state;
        this.#strikes = state === "ready" ? 0 : this.#strikes + 1;
        this.#advance();
      })
      .catch((error: unknown) => {
        console.error(error);
      });
  }

  readonly #readManifest = async (content: Content, entry: Entry, signal: AbortSignal) => {
    const file = await request(this.#service.net, content.url, signal);
    signal.throwIfAborted();
    entry.opened = readManifest(file, content.url, content.transform);
  };

  readonly #readMesh = async (content: Content, entry: Entry, signal: AbortSignal) => {
    const { terrain, draco } = this.#opened!;
    const { net, tell } = this.#service;
    const [west, north, east, south] = content.bounds;
    const middle = Float64Array.of(
      ((west + east) / 2 - 0.5) * 360,
      (latitudeOf((north + south) / 2) * 180) / Math.PI,
    );
    // Most buildings stand on this tile of the ground, which can travel at the same time.
    const first = terrain.at(middle);
    first.catch(() => undefined);
    const file = await request(net, content.url, signal);
    signal.throwIfAborted();
    const corners = cornersOf(readB3dm(file, draco), content.transform);
    await first;
    const ground = await terrain.at(centresOf(corners));
    signal.throwIfAborted();
    const mesh = standOnMap(corners, ground);
    if (!mesh) return;
    entry.triangles = mesh.indices.length / 3;
    tell({ kind: "mesh", id: entry.id, mesh });
  };

  #show(ids: readonly number[]): void {
    if (ids.length === this.#shown.length && ids.every((id, at) => id === this.#shown[at])) return;
    this.#shown = ids;
    this.#service.tell({ kind: "show", ids });
  }

  /** Lets go of what was out of view for the longest time, once there is too much. */
  #forget({ kept }: Limits): void {
    let triangles = 0;
    let manifests = 0;
    for (const entry of this.#entries.values()) {
      triangles += entry.triangles;
      if (entry.opened) manifests++;
    }
    if (triangles <= kept && manifests <= MANIFESTS) return;
    const idle = [...this.#entries]
      .filter(([, { used }]) => used !== this.#plan)
      .sort(([, a], [, b]) => a.used - b.used);
    const ids: number[] = [];
    for (const [url, entry] of idle) {
      if (entry.opened && manifests > MANIFESTS) {
        manifests--;
        this.#entries.delete(url);
      }
      if (entry.triangles === 0 || triangles <= kept) continue;
      triangles -= entry.triangles;
      ids.push(entry.id);
      this.#entries.delete(url);
    }
    if (ids.length > 0) this.#service.tell({ kind: "drop", ids });
  }

  #report(pending: number, failed: number, meshes: number): void {
    if (!this.#look) return;
    const { turn } = this.#look;
    this.#service.tell({ kind: "progress", turn, pending, failed, meshes });
  }
}

function readManifest(
  file: ArrayBuffer,
  url: string,
  transform: Content["transform"] = null,
): Tile {
  return readTileset(JSON.parse(new TextDecoder().decode(file)), url, transform);
}

function problemOf(error: unknown): Problem {
  if (error instanceof UnsupportedContent) return "unsupported";
  return error instanceof RequestError ? "unreachable" : "invalid";
}
