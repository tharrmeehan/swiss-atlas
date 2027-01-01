/**
 * Connects the buildings to the map, and says what became of them.
 *
 * What the visitor wants and what is on the screen are two things. The wish lives in the state of the
 * app. This class turns it into work, and reports back. Without the wish there is no worker, no layer
 * and no request: even the code for them is only loaded with the first building.
 */
import type { Theme } from "../map/palette";
import type { Limits, News, Order, Progress } from "./engine/streamer";
import type { View } from "./engine/view";
import { closeEnough, eased, Governor, PRESETS, type Preset, type Quality } from "./quality";
import type { BuildingLayer } from "./rendering/BuildingLayer";

export type BuildingStatus =
  | "off"
  /** On, but the map shows too much of the country. */
  | "waiting-for-zoom"
  | "loading"
  | "visible"
  /** Everything has arrived, and the source has no buildings here. */
  | "empty"
  /** Some are on the screen, others failed. */
  | "partial"
  | "unavailable"
  | "unsupported";

/** What the camera sees, in units of the map. */
export type Window = {
  readonly zoom: number;
  readonly centre: View["centre"];
  readonly corners: View["corners"];
  /** Width of a pixel in the centre. */
  readonly pixel: number;
  /** From the centre of the window to a corner, in pixels. */
  readonly halfDiagonal: number;
};

export interface BuildingStage {
  showBuildings(layer: BuildingLayer | null): void;
  window(): Window;
  onWindow(listener: (moving: boolean) => void): () => void;
}

export type BuildingWish = {
  readonly on: boolean;
  readonly quality: Quality;
  readonly theme: Theme;
  /** Something else is being analysed. Buildings step back. */
  readonly quiet: boolean;
};

export type BuildingWorker = {
  order: (order: Order) => void;
  close: () => void;
};

/** The heavy part, loaded on demand. */
export type Runtime = {
  Layer: typeof BuildingLayer;
  startWorker: (onNews: (news: News) => void, onCrash: () => void) => BuildingWorker;
};

/** Time between two plans while the map moves. */
const TURN_MS = 180;
/** Files on their way while the map moves. Most of them would be out of view when they arrive. */
const MOVING_REQUESTS = 3;
const QUIET = 0.45;
/** Pixels around the window for walls that lean in, and for the next step of a move. */
const MARGIN = 60;

const IDLE: Progress = { turn: 0, pending: 1, failed: 0, meshes: 0 };

type Session = {
  readonly layer: BuildingLayer;
  readonly worker: BuildingWorker;
  readonly stage: BuildingStage;
};

const supported = (): boolean =>
  typeof Worker === "function" &&
  typeof (globalThis as { WebAssembly?: unknown }).WebAssembly === "object";

export class Buildings {
  readonly #load: () => Promise<Runtime>;
  readonly #listeners = new Set<() => void>();
  readonly #governor = new Governor();
  #status: BuildingStatus = "off";
  #wish: BuildingWish = { on: false, quality: "balanced", theme: "light", quiet: false };
  #stage: BuildingStage | null = null;
  #unsubscribe: (() => void) | null = null;
  #session: Session | null = null;
  /** Counts what makes a started session useless: switched off, another map, a retry. */
  #epoch = 0;
  #starting = false;
  #near = false;
  #turn = 0;
  #progress: Progress = IDLE;
  #problem: "unavailable" | "unsupported" | null = null;
  #drawn = false;
  #moving = false;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(load: () => Promise<Runtime> = () => import("./runtime")) {
    this.#load = load;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly status = (): BuildingStatus => this.#status;

  // --- from the app ---------------------------------------------------------------------------

  /** The map, once it is complete. `null` when it goes away. */
  attach(stage: BuildingStage | null): void {
    if (stage === this.#stage) return;
    this.#end();
    this.#unsubscribe?.();
    this.#stage = stage;
    this.#unsubscribe = stage?.onWindow(this.#onWindow) ?? null;
    this.#update();
  }

  wish(wish: BuildingWish): void {
    const before = this.#wish;
    this.#wish = wish;
    if (wish.on !== before.on || wish.quality !== before.quality) this.#governor.reset();
    if (!wish.on) this.#end();
    const layer = this.#session?.layer;
    layer?.setTheme(wish.theme);
    layer?.setOpacity(wish.quiet ? QUIET : 1);
    layer?.setPreset(this.#preset());
    this.#update();
  }

  /** After a failure. What has arrived stays. */
  retry(): void {
    if (this.#problem) this.#restart();
    else this.#session?.worker.order({ kind: "retry" });
  }

  // --- the session ----------------------------------------------------------------------------

  #preset(): Preset {
    return eased(PRESETS[this.#wish.quality], this.#governor.strain);
  }

  #update(): void {
    const stage = this.#stage;
    if (!this.#wish.on || !stage) {
      this.#publish();
      return;
    }
    if (!supported()) this.#problem = "unsupported";
    if (this.#problem) {
      this.#publish();
      return;
    }
    const window = stage.window();
    const near = closeEnough(window.zoom, this.#near, this.#preset());
    if (!near) {
      if (this.#near) this.#rest();
      this.#publish();
      return;
    }
    this.#near = true;
    if (this.#session) this.#look(this.#session, window);
    else if (!this.#starting) void this.#begin(stage);
    this.#publish();
  }

  async #begin(stage: BuildingStage): Promise<void> {
    const epoch = this.#epoch;
    const current = () => epoch === this.#epoch;
    this.#starting = true;
    let runtime: Runtime;
    try {
      runtime = await this.#load();
    } catch {
      if (!current()) return;
      this.#starting = false;
      this.#problem = "unavailable";
      this.#publish();
      return;
    }
    // Switched off, or on another map, while the code was on its way.
    if (!current()) return;
    this.#starting = false;
    const layer = new runtime.Layer(this.#wish.theme, this.#preset(), {
      onDrawn: (drawn) => {
        if (!current()) return;
        this.#drawn = drawn;
        this.#publish();
      },
      onFrame: (now) => {
        if (!current() || !this.#governor.frame(now)) return;
        layer.setPreset(this.#preset());
        this.#schedule();
      },
      onLost: () => {
        if (!current()) return;
        // Not now: the map is in the middle of adding the layer.
        setTimeout(() => {
          if (current()) this.#restart();
        });
      },
    });
    layer.setOpacity(this.#wish.quiet ? QUIET : 1);
    const worker = runtime.startWorker(
      (news) => {
        if (current()) this.#onNews(layer, news);
      },
      () => {
        if (!current()) return;
        this.#problem = "unavailable";
        this.#publish();
      },
    );
    this.#session = { layer, worker, stage };
    stage.showBuildings(layer);
    this.#update();
  }

  /** Too far away for buildings. They are let go, but what is known about the country stays. */
  #rest(): void {
    this.#near = false;
    this.#turn++;
    this.#progress = { ...IDLE, turn: this.#turn };
    this.#session?.worker.order({ kind: "rest" });
  }

  /** From the beginning, at a zoom that was close enough before. */
  #restart(): void {
    const near = this.#near;
    this.#end();
    this.#near = near;
    this.#update();
  }

  #end(): void {
    this.#epoch++;
    this.#starting = false;
    this.#near = false;
    this.#problem = null;
    this.#drawn = false;
    this.#progress = { ...IDLE, turn: ++this.#turn };
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    const session = this.#session;
    this.#session = null;
    if (!session) return;
    session.worker.close();
    session.stage.showBuildings(null);
    session.layer.destroy();
  }

  #look({ layer, worker }: Session, window: Window): void {
    const { reach: times, limits } = this.#preset();
    const reach = times * window.halfDiagonal * window.pixel;
    layer.setFocus({ centre: window.centre, reach });
    const view: View = {
      centre: window.centre,
      corners: window.corners,
      reach,
      pixel: window.pixel,
      margin: MARGIN * window.pixel,
    };
    const now: Limits = this.#moving
      ? { ...limits, requests: Math.min(MOVING_REQUESTS, limits.requests) }
      : limits;
    worker.order({ kind: "look", turn: ++this.#turn, view, limits: now });
  }

  readonly #onWindow = (moving: boolean): void => {
    this.#moving = moving;
    if (this.#wish.on) this.#schedule();
  };

  /** At most one plan per `TURN_MS`. Following a vehicle moves the map with every frame. */
  #schedule(): void {
    this.#timer ??= setTimeout(() => {
      this.#timer = null;
      this.#update();
    }, TURN_MS);
  }

  #onNews(layer: BuildingLayer, news: News): void {
    switch (news.kind) {
      case "mesh":
        layer.add(news.id, news.mesh);
        return;
      case "show":
        layer.show(news.ids);
        return;
      case "drop":
        layer.drop(news.ids);
        return;
      case "problem":
        this.#problem = news.problem === "unsupported" ? "unsupported" : "unavailable";
        break;
      case "progress":
        // Every plan is answered at once. What an older one waited for says nothing about now.
        if (news.turn !== this.#turn) return;
        this.#progress = news;
    }
    this.#publish();
  }

  #publish(): void {
    const status = this.#judge();
    if (status === this.#status) return;
    this.#status = status;
    for (const listener of this.#listeners) listener();
  }

  /** "Visible" needs buildings on the screen. That files have arrived proves nothing. */
  #judge(): BuildingStatus {
    if (!this.#wish.on) return "off";
    if (this.#problem) return this.#problem;
    if (!this.#near) return this.#stage ? "waiting-for-zoom" : "loading";
    const { pending, failed, meshes } = this.#progress;
    if (this.#drawn) return failed > 0 ? "partial" : "visible";
    if (pending > 0 || meshes > 0) return "loading";
    return failed > 0 ? "unavailable" : "empty";
  }
}
