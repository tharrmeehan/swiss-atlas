/**
 * Connects the walks to the population, the playback clock and the map.
 *
 * Walks are trips the population already makes. This module only adds where they lead along, so no
 * count anywhere depends on it. Regions load when they come into view or when somebody in them is
 * selected.
 */
import type { BBox, WalkManifest, WalkRegionInfo } from "../../domain/contracts";
import { emptySnapshot, type Place, type Snapshot } from "../mobility/engine/evaluate";
import type { Playback } from "../mobility/playback";
import type { Population } from "../population/model";
import { loadRegion, loadWalkManifest } from "./data/load";
import { WalkEvaluator, type Whereabouts } from "./engine/walks";

/** Below this zoom a town is too small for single people. */
export const WALKER_ZOOM = 12.5;
/** Steps through a list in a fixed, mixed order. */
const STRIDE = 7919;
const VIEW_INTERVAL_MS = 200;

export type RegionState = "loading" | "ready" | "failed";

export type WalksView = {
  status: "idle" | "loading" | "ready" | "failed";
  manifest: WalkManifest | null;
  regions: Readonly<Record<number, RegionState>>;
  /** Communes in view that have walks, largest share of the view first. */
  inView: readonly number[];
  /** Records on a walk right now, by commune. Empty without a model for the day. */
  walking: Readonly<Record<number, number>>;
};

/** What the map has to draw. */
export interface WalkerStage {
  drawWalkers(snapshots: readonly Snapshot[], selected: Place | null): void;
  zoom(): number;
  follow(place: Place): void;
}

export class Walks {
  readonly #playback: Playback;
  readonly #population: Population;
  readonly #listeners = new Set<() => void>();
  readonly #loaded = new Map<number, { evaluator: WalkEvaluator; snapshot: Snapshot }>();
  #view: WalksView = { status: "idle", manifest: null, regions: {}, inView: [], walking: {} };
  #stage: WalkerStage | null = null;
  #abort: AbortController | null = null;
  #unsubscribe: (() => void)[] = [];
  #shown = false;
  #bounds: { box: BBox; zoom: number } | null = null;
  #selected: number | null = null;
  #following = false;
  #turn = 0;
  #lastView = -Infinity;

  constructor(playback: Playback, population: Population) {
    this.#playback = playback;
    this.#population = population;
  }

  // --- lifecycle ------------------------------------------------------------------------------

  start(): void {
    this.#abort = new AbortController();
    this.#unsubscribe = [
      this.#playback.onFrame(this.#onFrame),
      this.#population.subscribe(this.#advance),
    ];
    this.#advance();
  }

  stop(): void {
    for (const unsubscribe of this.#unsubscribe) unsubscribe();
    this.#abort?.abort();
    // A strict-mode restart has to be able to load again.
    const regions = Object.entries(this.#view.regions).filter(([, state]) => state === "ready");
    this.#publish({
      regions: Object.fromEntries(regions),
      ...(this.#view.status === "loading" ? { status: "idle" as const } : {}),
    });
  }

  /** Request whatever failed again. */
  retry(): void {
    const regions = Object.entries(this.#view.regions).filter(([, state]) => state !== "failed");
    this.#publish({
      regions: Object.fromEntries(regions),
      ...(this.#view.status === "failed" ? { status: "idle" as const } : {}),
    });
    this.#advance();
  }

  // --- what is shown --------------------------------------------------------------------------

  attach(stage: WalkerStage | null): void {
    this.#stage?.drawWalkers([], null);
    this.#stage = stage;
    this.#playback.redraw();
  }

  /** Whether the map shows walkers. The selected one is shown in any case. */
  show(on: boolean): void {
    this.#shown = on;
    this.#advance();
    this.#playback.redraw();
  }

  look(box: BBox, zoom: number): void {
    this.#bounds = { box, zoom };
    this.#advance();
    // Walkers appear and vanish with the zoom, also while the clock stands still.
    this.#playback.redraw();
  }

  select(person: number | null): void {
    this.#selected = person;
    this.#advance();
    this.#playback.redraw();
  }

  follow(on: boolean): void {
    this.#following = on;
    this.#playback.redraw();
  }

  // --- questions ------------------------------------------------------------------------------

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly view = (): WalksView => this.#view;

  /** The commune a resident lives in, if walks are modelled there. */
  homeRegion(person: number): WalkRegionInfo | null {
    const records = this.#population.loaded?.records;
    if (!records || person < 0 || person >= records.person.count) return null;
    const number = records.zone.number[records.person.home[person]!];
    return this.#view.manifest?.regions.find((region) => region.number === number) ?? null;
  }

  /** Walks of the commune a resident lives in, once they are loaded. */
  evaluatorOf(person: number): WalkEvaluator | null {
    const region = this.homeRegion(person);
    return region ? (this.#loaded.get(region.number)?.evaluator ?? null) : null;
  }

  whereabouts(person: number, instant: number): Whereabouts {
    const minute = this.#population.minuteAt(instant);
    const evaluator = minute === null ? null : this.evaluatorOf(person);
    return evaluator && minute !== null ? evaluator.locate(person, minute) : { state: "unknown" };
  }

  /**
   * A resident with a walk: somebody under way, or else one of the next to leave. The choice goes
   * through them in a fixed, mixed order, so it can be repeated and favours nobody. It has nothing
   * to do with the draws of the model. Takes the commune in view, or from afar one after the other.
   */
  async another(commune?: number): Promise<number | null> {
    const { manifest, inView } = this.#view;
    if (!manifest) return null;
    const near = (this.#bounds?.zoom ?? 0) >= WALKER_ZOOM ? inView[0] : undefined;
    const number =
      commune ?? near ?? manifest.regions[this.#turn % manifest.regions.length]?.number;
    const info = manifest.regions.find((region) => region.number === number);
    const records = this.#population.loaded?.records;
    if (!info || !records) return null;
    await this.#load(info);
    const evaluator = this.#loaded.get(info.number)?.evaluator;
    const minute = this.#population.minuteAt(this.#playback.view().instant);
    if (!evaluator || minute === null) return null;
    const candidates = evaluator.candidates(minute);
    if (candidates.length === 0) return null;
    const person = (turn: number) =>
      records.trip.person[
        evaluator.region.walks.trip[candidates[(turn * STRIDE) % candidates.length]!]!
      ]!;
    // Whoever is selected already would look like a button that does nothing.
    if (person(this.#turn) === this.#selected) this.#turn++;
    return person(this.#turn++);
  }

  /** The drawn walker nearest to a point, in Web Mercator units relative to `ORIGIN`. */
  pick(x: number, y: number, reach: number): number | null {
    const people = this.#population.loaded?.records.trip.person;
    if (!people || !this.#visible()) return null;
    let best = reach * reach;
    let found: number | null = null;
    for (const { snapshot } of this.#loaded.values()) {
      for (let row = 0; row < snapshot.count; row++) {
        const distance = (snapshot.x[row]! - x) ** 2 + (snapshot.y[row]! - y) ** 2;
        if (distance < best) {
          best = distance;
          found = people[snapshot.trip[row]!]!;
        }
      }
    }
    return found;
  }

  // --- loading --------------------------------------------------------------------------------

  /**
   * Loads what is needed now and is neither there nor on its way. The list of communes is always
   * needed: it is what the panel offers, also while walkers are switched off.
   */
  readonly #advance = (): void => {
    const records = this.#population.loaded?.records;
    const signal = this.#abort?.signal;
    if (!records || !signal || signal.aborted) return;
    const { status, manifest, regions } = this.#view;
    if (status === "idle") {
      this.#publish({ status: "loading" });
      loadWalkManifest(records, signal).then(
        (loaded) => {
          this.#publish({ status: "ready", manifest: loaded });
          this.#advance();
        },
        (error: unknown) => {
          if (signal.aborted) return;
          console.error(error);
          this.#publish({ status: "failed" });
        },
      );
      return;
    }
    if (!manifest) return;
    const inView = this.#bounds ? regionsIn(manifest, this.#bounds.box) : [];
    if (inView.join() !== this.#view.inView.join()) this.#publish({ inView });
    const near = this.#shown && (this.#bounds?.zoom ?? 0) >= WALKER_ZOOM ? inView : [];
    const home = this.#selected === null ? null : this.homeRegion(this.#selected);
    for (const info of manifest.regions) {
      const wanted = near.includes(info.number) || info.number === home?.number;
      if (wanted && regions[info.number] === undefined) void this.#load(info);
    }
  };

  readonly #pending = new Map<number, Promise<void>>();

  async #load(info: WalkRegionInfo): Promise<void> {
    if (this.#loaded.has(info.number)) return;
    const known = this.#pending.get(info.number);
    if (known) return known;
    const records = this.#population.loaded?.records;
    const signal = this.#abort?.signal;
    if (!records || !signal) return;
    this.#setRegion(info.number, "loading");
    const request = loadRegion(info, records, signal)
      .then(
        (region) => {
          this.#loaded.set(info.number, {
            evaluator: new WalkEvaluator(region, records),
            snapshot: emptySnapshot(),
          });
          this.#setRegion(info.number, "ready");
          this.#lastView = -Infinity;
          this.#playback.redraw();
        },
        (error: unknown) => {
          if (signal.aborted) return;
          console.error(error);
          this.#setRegion(info.number, "failed");
        },
      )
      .finally(() => this.#pending.delete(info.number));
    this.#pending.set(info.number, request);
    return request;
  }

  // --- frames ---------------------------------------------------------------------------------

  readonly #visible = (): boolean => this.#shown && (this.#stage?.zoom() ?? 0) >= WALKER_ZOOM;

  readonly #onFrame = (instant: number): void => {
    const minute = this.#population.minuteAt(instant);
    const visible = this.#visible() && minute !== null;
    const snapshots: Snapshot[] = [];
    for (const { evaluator, snapshot } of this.#loaded.values()) {
      if (visible) {
        evaluator.snapshot(minute, snapshot);
        snapshots.push(snapshot);
      } else {
        snapshot.count = 0;
      }
    }
    const place = this.#selected === null ? null : this.#placeOf(this.#selected, minute);
    this.#stage?.drawWalkers(snapshots, place);
    if (place && this.#following) this.#stage?.follow(place);

    const now = performance.now();
    if (now - this.#lastView < VIEW_INTERVAL_MS && this.#playback.view().playing) return;
    this.#lastView = now;
    const walking: Record<number, number> = {};
    if (minute !== null) {
      for (const [number, { evaluator }] of this.#loaded) walking[number] = evaluator.count(minute);
    }
    if (!sameCounts(walking, this.#view.walking)) this.#publish({ walking });
  };

  #placeOf(person: number, minute: number | null): Place | null {
    const evaluator = minute === null ? null : this.evaluatorOf(person);
    const found = evaluator && minute !== null ? evaluator.locate(person, minute) : null;
    return found && found.state !== "unknown" ? found.place : null;
  }

  #setRegion(number: number, state: RegionState): void {
    this.#publish({ regions: { ...this.#view.regions, [number]: state } });
  }

  #publish(change: Partial<WalksView>): void {
    this.#view = { ...this.#view, ...change };
    for (const listener of this.#listeners) listener();
  }
}

function sameCounts(a: Readonly<Record<number, number>>, b: Readonly<Record<number, number>>) {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length && keys.every((key) => a[Number(key)] === b[Number(key)])
  );
}

/** Communes whose box touches the view, by the size of the common part. */
function regionsIn({ regions }: WalkManifest, [west, south, east, north]: BBox): number[] {
  return regions
    .map(({ number, bbox }) => ({
      number,
      size:
        Math.max(0, Math.min(east, bbox[2]) - Math.max(west, bbox[0])) *
        Math.max(0, Math.min(north, bbox[3]) - Math.max(south, bbox[1])),
    }))
    .filter(({ size }) => size > 0)
    .sort((a, b) => b.size - a.size)
    .map(({ number }) => number);
}
