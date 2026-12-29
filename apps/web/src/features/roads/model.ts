/**
 * Connects the simulated cars to the population, the playback clock and the map.
 *
 * Drives are trips the population already makes. This module adds which road they take, so no count
 * of people depends on it. There is no second clock and no routing: every state is read from files.
 */
import type { BBox, RoadManifest } from "../../domain/contracts";
import { emptySnapshot, MOVING, type Place, type Snapshot } from "../mobility/engine/evaluate";
import type { Playback } from "../mobility/playback";
import { degrees } from "../mobility/rendering/route";
import type { Population } from "../population/model";
import { loadRoadManifest, loadRoads, loadShard } from "./data/load";
import { MINUTE_MS, type RoadRecords } from "./data/roads";
import { course, DriveEvaluator, type EdgeUse, type Position, type RunName } from "./engine/drives";

/** Below this zoom single cars would hide the roads they are on. */
export const CAR_ZOOM = 10.5;
/** Cars that entered one direction of a road within the window. The same scale at every time. */
export const USE_BREAKS = [1, 2, 4, 8] as const;
const STRIDE = 7919;
const VIEW_INTERVAL_MS = 200;
/** Files are asked for this long before the clock reaches them, at the shown speed. */
const AHEAD_MS = 10_000;

export type FileState = "loading" | "ready" | "failed";

export type RoadsNow = {
  driving: number;
  /** In the queue at the limited place. */
  queueing: number;
  /** Arrived before the plan says so. */
  early: number;
  /** Driving, but their route could not be loaded. */
  missing: number;
  entries: number;
  vehicleKm: number;
  /** The window began before the modelled day, so it holds less than its length. */
  partial: boolean;
};

export type RoadsView = {
  /** Of the roads and drives. The manifest is there earlier. */
  status: "idle" | "loading" | "ready" | "failed";
  manifest: RoadManifest | null;
  /** By path of the file. */
  files: Readonly<Record<string, FileState>>;
  run: RunName;
  /** `null` without a model for the day. */
  now: RoadsNow | null;
  /** Why the day has no model, if it has none. */
  closed: "weekend" | "holiday" | null;
  /** Everything the window needs is there. Without it, an empty road says nothing. */
  known: boolean;
  /** Cars waiting per outlet of the limited place. */
  queues: readonly { edge: number; cars: number }[];
  /** The map shows no part of the region. */
  outside: boolean;
};

/** Class per direction of a segment, 0 where nobody came by. */
export type UseClasses = ReadonlyMap<number, readonly [forward: number, backward: number]>;

export interface RoadStage {
  drawCars(snapshots: readonly Snapshot[], selected: Place | null): void;
  paintRoads(classes: UseClasses | null): void;
  zoom(): number;
  follow(place: Place): void;
}

export class Roads {
  readonly #playback: Playback;
  readonly #population: Population;
  readonly #listeners = new Set<() => void>();
  #view: RoadsView = {
    status: "idle",
    manifest: null,
    files: {},
    run: "free",
    now: null,
    closed: null,
    known: false,
    queues: [],
    outside: false,
  };
  #evaluator: DriveEvaluator | null = null;
  #courses: Record<RunName, Uint32Array> | null = null;
  readonly #snapshot = emptySnapshot(256);
  #stage: RoadStage | null = null;
  #abort: AbortController | null = null;
  #unsubscribe: (() => void)[] = [];
  /** `manifest` is enough to know whether somebody lives in the region. */
  #wanted: "nothing" | "manifest" | "everything" = "nothing";
  #manifestAsked = false;
  #open = false;
  #cars = false;
  #use = false;
  #selected: number | null = null;
  #following = false;
  #bounds: { box: BBox; zoom: number } | null = null;
  #turn = 0;
  #lastView = -Infinity;
  /** What the map was painted for last. */
  #painted: string | null = null;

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
    this.#manifestAsked = this.#view.manifest !== null;
    this.#publish({
      files: keep(this.#view.files, "ready"),
      ...(this.#view.status === "loading" ? { status: "idle" as const } : {}),
    });
  }

  /** Learn which region has drives. */
  prepare(): void {
    if (this.#wanted === "nothing") this.#wanted = "manifest";
    this.#advance();
  }

  /** Load the drives as soon as the population is there. */
  open(): void {
    this.#wanted = "everything";
    this.#population.open();
    this.#advance();
  }

  /** Request whatever failed again. */
  retry(): void {
    this.#publish({
      files: Object.fromEntries(
        Object.entries(this.#view.files).filter(([, state]) => state !== "failed"),
      ),
      ...(this.#view.status === "failed" ? { status: "idle" as const } : {}),
    });
    this.#population.open();
    this.#advance();
    this.#playback.redraw();
  }

  // --- what is shown --------------------------------------------------------------------------

  attach(stage: RoadStage | null): void {
    if (!stage) {
      this.#stage?.drawCars([], null);
      this.#stage?.paintRoads(null);
    }
    this.#stage = stage;
    this.#painted = null;
    this.#playback.redraw();
  }

  /** Whether the view is open, and what the map shows then. A selected car is shown in any case. */
  show({ open, cars, use }: { open: boolean; cars: boolean; use: boolean }): void {
    this.#open = open;
    this.#cars = cars;
    this.#use = use;
    this.#painted = null;
    this.#refresh();
  }

  look(box: BBox, zoom: number): void {
    this.#bounds = { box, zoom };
    this.#checkOutside();
    // Cars appear and vanish with the zoom, also while the clock stands still.
    this.#playback.redraw();
  }

  /** The second run has the same cars, routes and departures. */
  setRun(run: RunName): void {
    const wanted = this.#view.manifest?.comparison === null ? "free" : run;
    if (wanted === this.#view.run) return;
    this.#publish({ run: wanted });
    this.#painted = null;
    this.#refresh();
  }

  select(car: number | null): void {
    this.#selected = car;
    this.#refresh();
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

  readonly view = (): RoadsView => this.#view;

  get evaluator(): DriveEvaluator | null {
    return this.#evaluator;
  }

  get records(): RoadRecords | null {
    return this.#evaluator?.roads ?? null;
  }

  /** Cars on the road by minute of the day. */
  get course(): Uint32Array | null {
    return this.#courses?.[this.#view.run] ?? null;
  }

  /** Milliseconds since midnight of the modelled day, or `null` without a model. */
  clock(instant: number): number | null {
    const minute = this.#population.minuteAt(instant);
    return minute === null ? null : Math.floor(minute * MINUTE_MS);
  }

  /** Entity id of the commune a resident lives in. */
  homeOf(person: number): string | null {
    const loaded = this.#population.loaded;
    const home = loaded?.records.person.home[person];
    return loaded && home !== undefined ? (loaded.ids[home] ?? null) : null;
  }

  /** Outcome of a trip of the population, or `null` when it is not one of the region. */
  tripOf(trip: number): { status: number; journey: number } | null {
    const trips = this.records?.trips;
    if (!trips) return null;
    const index = find(trips.row, trips.count, trip);
    return index < 0 ? null : { status: trips.status[index]!, journey: trips.journey[index]! };
  }

  /** The car a resident drives today, or `null`. */
  carOf(person: number): number | null {
    const population = this.#population.loaded?.records;
    const roads = this.records;
    if (!population || !roads || person < 0 || person >= population.person.count) return null;
    const { firstTrip } = population.person;
    for (let trip = firstTrip[person]!; trip < firstTrip[person + 1]!; trip++) {
      const journey = this.tripOf(trip)?.journey ?? -1;
      if (journey >= 0) return roads.journeys.car[journey]!;
    }
    return null;
  }

  driverOf(journey: number): number {
    return this.#population.loaded!.records.trip.person[this.records!.journeys.trip[journey]!]!;
  }

  journeysOf(car: number): number[] {
    const cars = this.records?.cars;
    if (!cars || car < 0 || car >= cars.count) return [];
    return Array.from(cars.journey.subarray(cars.first[car], cars.first[car + 1]));
  }

  /** The drive of a car that is under way, comes next, or was the last one. */
  journeyAt(car: number, clock: number | null): number | null {
    const roads = this.records;
    if (!roads) return null;
    const all = this.journeysOf(car);
    // Until the planned arrival, the driver waits at the destination of this drive.
    const { planned } = roads.journeys;
    return all.find((journey) => clock === null || clock < planned[journey]!) ?? all.at(-1) ?? null;
  }

  locate(journey: number, clock: number): Position | null {
    return this.#evaluator?.locate(journey, clock, this.#view.run) ?? null;
  }

  use(edge: number, clock: number): EdgeUse | null {
    const { manifest, run } = this.#view;
    return manifest && this.#evaluator
      ? this.#evaluator.use(edge, clock, manifest.windowMinutes * MINUTE_MS, run)
      : null;
  }

  /** The number to show a single car under. It is not a number plate. */
  title(car: number): string {
    return `Car ${String(car).padStart(4, "0")}`;
  }

  /**
   * A car to follow: one under way, in view if possible, or else one of the next to leave. The choice
   * goes through them in a fixed, mixed order, so it can be repeated and favours nobody.
   */
  another(instant: number): number | null {
    const clock = this.clock(instant);
    const evaluator = this.#evaluator;
    if (!evaluator || clock === null) return null;
    const { car } = evaluator.roads.journeys;
    const under: number[] = [];
    evaluator.forEachBetween(clock, clock, this.#view.run, (journey) => under.push(journey));
    const near = this.#zoomedIn()
      ? under.filter((journey) => this.#inView(evaluator.locate(journey, clock, this.#view.run)))
      : [];
    const pool =
      near.length > 0 ? near : under.length > 0 ? under : evaluator.nextDepartures(clock);
    if (pool.length === 0) return null;
    const pick = () => car[pool[(this.#turn * STRIDE) % pool.length]!]!;
    // Whoever is selected already would look like a button that does nothing.
    if (pick() === this.#selected) this.#turn++;
    const found = pick();
    this.#turn++;
    return found;
  }

  /** The minute with the most cars on the road. */
  busiest(): number {
    const { course } = this;
    return course ? course.indexOf(Math.max(...course)) : 0;
  }

  /** The drawn car nearest to a point, in Web Mercator units relative to `ORIGIN`. */
  pick(x: number, y: number, reach: number): number | null {
    const roads = this.records;
    if (!roads) return null;
    let best = reach * reach;
    let found: number | null = null;
    for (let row = 0; row < this.#snapshot.count; row++) {
      const distance = (this.#snapshot.x[row]! - x) ** 2 + (this.#snapshot.y[row]! - y) ** 2;
      if (distance < best) {
        best = distance;
        found = roads.journeys.car[this.#snapshot.trip[row]!]!;
      }
    }
    return found;
  }

  #checkOutside(): void {
    const box = this.#bounds?.box;
    const region = this.#view.manifest?.bbox;
    if (!box || !region) return;
    const outside =
      box[0] > region[2] || box[2] < region[0] || box[1] > region[3] || box[3] < region[1];
    if (outside !== this.#view.outside) this.#publish({ outside });
  }

  #zoomedIn(): boolean {
    return (this.#bounds?.zoom ?? 0) >= CAR_ZOOM;
  }

  #inView(position: Position | null): boolean {
    const box = this.#bounds?.box;
    if (!box || !position) return false;
    const [lon, lat] = degrees(position.place.x, position.place.y);
    return lon >= box[0] && lat >= box[1] && lon <= box[2] && lat <= box[3];
  }

  // --- loading --------------------------------------------------------------------------------

  readonly #advance = (): void => {
    const records = this.#population.loaded?.records;
    const signal = this.#abort?.signal;
    if (this.#wanted === "nothing" || !records || !signal || signal.aborted) return;
    const fail = (error: unknown) => {
      if (signal.aborted) return;
      console.error(error);
      this.#manifestAsked = this.#view.manifest !== null;
      this.#publish({ status: "failed" });
    };
    const { manifest, status } = this.#view;
    if (!manifest) {
      if (this.#manifestAsked || status === "failed") return;
      this.#manifestAsked = true;
      loadRoadManifest(records, signal).then((loaded) => {
        this.#publish({
          manifest: loaded,
          ...(loaded.comparison === null ? { run: "free" as const } : {}),
        });
        this.#checkOutside();
        this.#advance();
      }, fail);
      return;
    }
    if (this.#wanted !== "everything" || status !== "idle") return;
    this.#publish({ status: "loading" });
    const load = async () => {
      const roads = await loadRoads(manifest, records, signal);
      signal.throwIfAborted();
      this.#evaluator = new DriveEvaluator(roads);
      this.#courses = { free: course(roads, "free"), limited: course(roads, "limited") };
      this.#publish({ status: "ready", files: {} });
      this.#refresh();
    };
    load().catch(fail);
  };

  /**
   * Asks for the parts of the day that the window needs, and for the next one while time runs. A
   * request for hours nobody looks at any more is given up. Returns whether everything is there.
   */
  #require(clock: number): boolean {
    const { manifest, files } = this.#view;
    if (!manifest || !this.#evaluator) return false;
    const { playing, speed } = this.#playback.view();
    const from = clock - manifest.windowMinutes * MINUTE_MS;
    const until = clock + (playing ? AHEAD_MS * speed : 0);
    // A selected car shows its whole day, also the drive home.
    const own =
      this.#selected === null
        ? []
        : this.journeysOf(this.#selected).map(
            (journey) => this.records!.journeys.departure[journey]!,
          );
    let complete = true;
    for (const info of manifest.shards) {
      const [start, end] = [info.startMinute * MINUTE_MS, info.endMinute * MINUTE_MS];
      const inWindow = start <= clock && end > from;
      const wanted =
        inWindow ||
        (start <= until && end > from) ||
        own.some((departure) => departure >= start && departure < end);
      const state = files[info.path];
      if (wanted && state === undefined) this.#loadShard(info);
      else if (!wanted && state === "loading") this.#requests.get(info.path)?.abort();
      if (inWindow && state !== "ready") complete = false;
    }
    return complete;
  }

  readonly #requests = new Map<string, AbortController>();

  #loadShard(info: RoadManifest["shards"][number]): void {
    const evaluator = this.#evaluator;
    if (!evaluator) return;
    const abort = new AbortController();
    this.#requests.set(info.path, abort);
    const signal = AbortSignal.any([abort.signal, this.#abort!.signal]);
    this.#setFile(info.path, "loading");
    loadShard(info, evaluator.roads, signal)
      .then(
        (shard) => {
          if (signal.aborted) return;
          evaluator.add(shard);
          this.#setFile(info.path, "ready");
        },
        (error: unknown) => {
          if (signal.aborted) return;
          // One missing part of the day does not take the others along.
          console.error(error);
          this.#setFile(info.path, "failed");
        },
      )
      .finally(() => {
        this.#requests.delete(info.path);
        if (signal.aborted && this.#view.files[info.path] === "loading") {
          this.#setFile(info.path, undefined);
        }
        this.#refresh();
      });
  }

  // --- frames ---------------------------------------------------------------------------------

  /** Draw and count again at the next frame. */
  #refresh(): void {
    this.#lastView = -Infinity;
    this.#playback.redraw();
  }

  readonly #onFrame = (instant: number): void => {
    const evaluator = this.#evaluator;
    if (!evaluator || !this.#view.manifest) return;
    const active = this.#open || this.#selected !== null;
    const clock = active ? this.clock(instant) : null;
    const complete = clock !== null && this.#require(clock);
    const { run } = this.#view;
    const shown =
      this.#open && this.#cars && this.#stage !== null && this.#stage.zoom() >= CAR_ZOOM;
    const totals = clock === null ? null : evaluator.snapshot(clock, run, this.#snapshot);
    // Without a model for the day, the cars of the last one must not stay behind.
    if (!shown || !totals) this.#snapshot.count = 0;
    const place = clock === null ? null : this.#selectedPlace(clock);
    this.#stage?.drawCars(shown ? [this.#snapshot] : [], place);
    // A parked car stays where it is, and so does the map.
    if (place && this.#following && place.state === MOVING) this.#stage?.follow(place);

    const { playing } = this.#playback.view();
    const now = performance.now();
    if (now - this.#lastView < VIEW_INTERVAL_MS && playing) return;
    this.#lastView = now;
    if (clock === null || !totals) {
      this.#paint(null, "nothing");
      this.#update({
        now: null,
        closed: this.#population.closedAt(instant),
        known: false,
        queues: [],
      });
      return;
    }
    const window = this.#view.manifest.windowMinutes * MINUTE_MS;
    const minute = Math.floor(clock / MINUTE_MS);
    let entries = 0;
    const uses = new Map<number, number>();
    evaluator.forEachEntry(clock - window, clock, run, (edge) => {
      entries++;
      uses.set(edge, (uses.get(edge) ?? 0) + 1);
    });
    if (this.#open && this.#use && complete) {
      // While time runs, once per simulated minute is as often as anybody can see.
      this.#paint(uses, `${run}/${playing ? minute : clock}`);
    } else this.#paint(null, "nothing");
    const outlets = run === "limited" ? (this.#view.manifest.comparison?.outlets ?? []) : [];
    this.#update({
      now: {
        ...totals,
        early: evaluator.early(clock, run),
        entries,
        vehicleKm: evaluator.metresBetween(clock - window, clock, run) / 1000,
        partial: clock < window,
      },
      closed: null,
      known: complete,
      queues: [...evaluator.queues(outlets, clock)]
        .map(([edge, waiting]) => ({ edge, cars: waiting.length }))
        .filter(({ cars }) => cars > 0),
    });
  };

  #selectedPlace(clock: number): Place | null {
    if (this.#selected === null) return null;
    const journey = this.journeyAt(this.#selected, clock);
    if (journey === null) return null;
    return this.#evaluator?.locate(journey, clock, this.#view.run)?.place ?? null;
  }

  #paint(uses: ReadonlyMap<number, number> | null, what: string): void {
    if (this.#painted === what || !this.#stage) return;
    this.#painted = what;
    if (!uses) {
      this.#stage.paintRoads(null);
      return;
    }
    const classes = new Map<number, [number, number]>();
    for (const [edge, count] of uses) {
      const own = classes.get(edge >> 1) ?? [0, 0];
      own[edge & 1] = classOfUse(count);
      classes.set(edge >> 1, own);
    }
    this.#stage.paintRoads(classes);
  }

  /** Numbers that have not changed would only make everybody render again. */
  #update(change: Pick<RoadsView, "now" | "closed" | "known" | "queues">): void {
    const before = this.#view;
    if (JSON.stringify(change) === JSON.stringify(pick(before))) return;
    this.#publish(change);
  }

  #setFile(path: string, state: FileState | undefined): void {
    const files = Object.fromEntries(
      Object.entries(this.#view.files).filter(([name]) => name !== path),
    );
    this.#publish({ files: state ? { ...files, [path]: state } : files });
  }

  #publish(change: Partial<RoadsView>): void {
    this.#view = { ...this.#view, ...change };
    for (const listener of this.#listeners) listener();
  }
}

const pick = ({ now, closed, known, queues }: RoadsView) => ({ now, closed, known, queues });

const keep = (files: RoadsView["files"], wanted: FileState) =>
  Object.fromEntries(Object.entries(files).filter(([, state]) => state === wanted));

/** 0 for none, then the last of `USE_BREAKS` that is reached, from 1. */
export const classOfUse = (count: number): number =>
  USE_BREAKS.filter((limit) => count >= limit).length;

function find(values: ArrayLike<number>, count: number, wanted: number): number {
  let low = 0;
  let high = count - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (values[middle] === wanted) return middle;
    if (values[middle]! < wanted) low = middle + 1;
    else high = middle - 1;
  }
  return -1;
}
