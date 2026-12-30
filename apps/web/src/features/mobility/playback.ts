/**
 * Runs the playback: loads timetables, advances the clock, evaluates positions and tells the map and
 * the interface about it. Framework-free, so React never takes part in the frame loop.
 */
import { TRANSIT_MODES, type TransitManifest, type TransitMode } from "../../domain/contracts";
import { loadTimetable, loadTransitManifest } from "./data/load";
import type { Timetable } from "./data/timetable";
import { StopIndex } from "./engine/board";
import { PlaybackClock } from "./engine/clock";
import {
  emptySnapshot,
  Evaluator,
  grow,
  MOVING,
  type Place,
  type Snapshot,
  type Totals,
} from "./engine/evaluate";
import { describeJourney, type Journey } from "./engine/journey";
import { ServiceCalendar } from "./engine/time";

/** Non-mutating scenario delay override for one trip instance. */
export type PlaybackDelay = {
  readonly mode: TransitMode;
  readonly trip: number;
  readonly day: number;
  readonly fromStopSequence: number;
  readonly delaySeconds: number;
};

/** One trip on one service day. */
export type TripRef = { mode: TransitMode; trip: number; day: number };

export type ModeState = "loading" | "ready" | "failed" | "absent";

export type PlaybackView = {
  /** `null` until the manifest is there. */
  calendar: ServiceCalendar | null;
  manifest: TransitManifest | null;
  error: boolean;
  modes: Readonly<Record<TransitMode, ModeState>>;
  /** The timetable covers today, so the clock time can be shown. */
  coversToday: boolean;
  instant: number;
  playing: boolean;
  speed: number;
  /** Trips running now, for every loaded mode, whether or not it is shown. */
  totals: Readonly<Partial<Record<TransitMode, Totals>>>;
};

/** What the map has to draw. */
export interface VehicleStage {
  draw(snapshots: readonly ShownSnapshot[], selected: SelectedVehicle | null): void;
  /** Metres covered by one pixel at the current zoom. */
  metresPerPixel(): number;
  follow(place: Place): void;
}

/** The timetable tells which line a trip belongs to. */
export type ShownSnapshot = { mode: TransitMode; snapshot: Snapshot; timetable: Timetable };
export type SelectedVehicle = TripRef & { place: Place; timetable: Timetable };

/** Rail first: it gives the country its shape and is a quarter of the size of the bus file. */
const LOAD_ORDER: readonly TransitMode[] = ["rail", "tram", "ferry", "cableway", "bus"];
const VIEW_INTERVAL_MS = 200;
const TOP_SPEED_MS = 55;
export const DEFAULT_SPEED = 60;
/** A morning with much traffic makes a better start than an arbitrary, possibly empty, night. */
const START_HOUR = 7;
const START_MINUTE = 30;

const everyMode = <T>(value: T) =>
  Object.fromEntries(TRANSIT_MODES.map((mode) => [mode, value])) as Record<TransitMode, T>;

type Loaded = { evaluator: Evaluator; stops: StopIndex; snapshot: Snapshot };

export type PlaybackOptions = {
  /** Local date and time to open with, for example from a link. */
  at?: string | undefined;
  autoplay: boolean;
  /** Visitors who prefer less motion get one still picture per second. */
  reducedMotion: boolean;
};

export class Playback {
  #view: PlaybackView = {
    calendar: null,
    manifest: null,
    error: false,
    modes: everyMode<ModeState>("loading"),
    coversToday: false,
    instant: 0,
    playing: false,
    speed: DEFAULT_SPEED,
    totals: {},
  };
  readonly #options: PlaybackOptions;
  readonly #loaded = new Map<TransitMode, Loaded>();
  readonly #listeners = new Set<() => void>();
  readonly #followers = new Set<(instant: number) => void>();
  #clock: PlaybackClock | null = null;
  #stage: VehicleStage | null = null;
  #shown: ReadonlySet<TransitMode> = new Set();
  #selected: TripRef | null = null;
  #following = false;
  #canceled: ReadonlySet<string> | null = null;
  #delays: ReadonlyMap<string, PlaybackDelay> | null = null;
  #abort: AbortController | null = null;
  #frame = 0;
  #lastDraw = -Infinity;
  #lastView = -Infinity;
  /** Something other than the passing of time changed the picture. */
  #stale = true;
  #resumeOnReturn = false;
  /** Signal of the load that is under way. One at a time, or files would be requested twice. */
  #loading: AbortSignal | null = null;
  #loadAgain = false;

  constructor(options: PlaybackOptions) {
    this.#options = options;
  }

  // --- lifecycle ------------------------------------------------------------------------------

  start(): void {
    this.#abort = new AbortController();
    document.addEventListener("visibilitychange", this.#onVisibility);
    this.#frame = requestAnimationFrame(this.#onFrame);
    void this.#load(this.#abort.signal);
  }

  stop(): void {
    this.#abort?.abort();
    cancelAnimationFrame(this.#frame);
    document.removeEventListener("visibilitychange", this.#onVisibility);
  }

  /** Request whatever failed again. */
  retry(): void {
    if (this.#abort) void this.#load(this.#abort.signal);
  }

  async #load(signal: AbortSignal): Promise<void> {
    const { modes } = this.#view;
    // Whatever is tried again shows as loading at once, also while another file is still under way.
    this.#publish({
      error: false,
      modes: Object.fromEntries(
        TRANSIT_MODES.map((mode) => [mode, modes[mode] === "failed" ? "loading" : modes[mode]]),
      ) as Record<TransitMode, ModeState>,
    });
    if (this.#loading === signal) {
      this.#loadAgain = true;
      return;
    }
    this.#loading = signal;
    do {
      this.#loadAgain = false;
      await this.#loadMissing(signal);
      // Asked for again in the meantime.
    } while (this.#loadAgain as boolean);
    if (this.#loading === signal) this.#loading = null;
  }

  async #loadMissing(signal: AbortSignal): Promise<void> {
    let { manifest, calendar } = this.#view;
    if (!manifest || !calendar) {
      try {
        manifest = await loadTransitManifest(signal);
      } catch (error) {
        if (signal.aborted) return;
        console.error(error);
        this.#publish({ error: true, modes: everyMode<ModeState>("failed") });
        return;
      }
      calendar = new ServiceCalendar(manifest.timezone, manifest.firstDate, manifest.lastDate);
      this.#clock = new PlaybackClock(calendar.start, calendar.end, this.#opening(calendar));
      this.#clock.setSpeed(DEFAULT_SPEED, performance.now());
      this.#publish({
        manifest,
        calendar,
        coversToday: covers(calendar, calendar.dayAt(Date.now())),
        error: false,
      });
      if (this.#options.autoplay) this.play();
    }
    for (const mode of LOAD_ORDER) {
      if (this.#loaded.has(mode)) continue;
      const info = manifest.modes.find((candidate) => candidate.mode === mode);
      if (!info) {
        this.#setMode(mode, "absent");
        continue;
      }
      this.#setMode(mode, "loading");
      try {
        const timetable = await loadTimetable(info.path, calendar.dayCount, signal);
        this.#loaded.set(mode, {
          evaluator: new Evaluator(timetable, calendar, manifest.latestMinute),
          stops: new StopIndex(timetable),
          snapshot: emptySnapshot(),
        });
        this.#setMode(mode, "ready");
      } catch (error) {
        if (signal.aborted) return;
        // One missing mode does not take the others along.
        console.error(error);
        this.#setMode(mode, "failed");
      }
    }
  }

  #opening(calendar: ServiceCalendar): number {
    const wanted = this.#options.at === undefined ? null : calendar.parse(this.#options.at);
    if (wanted !== null) return wanted;
    const today = calendar.dayAt(Date.now());
    return calendar.at(covers(calendar, today) ? today : 0, START_HOUR, START_MINUTE);
  }

  // --- controls -------------------------------------------------------------------------------

  play(): void {
    this.#clock?.play(performance.now());
    this.#changed();
  }

  pause(): void {
    this.#clock?.pause(performance.now());
    this.#changed();
  }

  setSpeed(speed: number): void {
    this.#clock?.setSpeed(speed, performance.now());
    this.#changed();
  }

  seek(instant: number): void {
    this.#clock?.seek(instant, performance.now());
    this.#changed();
  }

  step(milliseconds: number): void {
    if (this.#clock) this.seek(this.#clock.at(performance.now()) + milliseconds);
  }

  /** Back to the time and speed the atlas opens with. */
  reset(): void {
    const { calendar } = this.#view;
    if (!calendar) return;
    this.pause();
    this.setSpeed(DEFAULT_SPEED);
    this.seek(this.#opening(calendar));
  }

  // --- what is shown --------------------------------------------------------------------------

  attach(stage: VehicleStage | null): void {
    this.#stage = stage;
    this.#changed();
  }

  show(modes: ReadonlySet<TransitMode>): void {
    this.#shown = modes;
    this.#changed();
  }

  select(trip: TripRef | null): void {
    this.#selected = trip;
    this.#changed();
  }

  follow(on: boolean): void {
    this.#following = on;
    this.#changed();
  }

  /**
   * Non-mutating scenario override: hides canceled `${mode}:${trip}:${day}` instances during
   * Scenario Lab comparison without touching the underlying Timetable.
   */
  setCanceled(keys: ReadonlySet<string> | null): void {
    const next = keys && keys.size > 0 ? keys : null;
    if (this.#canceled === null && next === null) return;
    if (
      this.#canceled &&
      next &&
      this.#canceled.size === next.size &&
      [...this.#canceled].every((key) => next.has(key))
    ) {
      return;
    }
    this.#canceled = next;
    this.#changed();
  }

  isCanceled(mode: TransitMode, trip: number, day: number): boolean {
    return this.#canceled?.has(`${mode}:${trip}:${day}`) ?? false;
  }

  /**
   * Non-mutating scenario delay override: shifts vehicle position and displayed stop times for
   * delayed `${mode}:${trip}:${day}` instances without mutating the underlying Timetable.
   */
  setDelays(delays: ReadonlyMap<string, PlaybackDelay> | null): void {
    const next = delays && delays.size > 0 ? delays : null;
    if (this.#delays === null && next === null) return;
    if (
      this.#delays &&
      next &&
      this.#delays.size === next.size &&
      [...this.#delays.entries()].every(([key, val]) => {
        const other = next.get(key);
        return (
          other !== undefined &&
          other.fromStopSequence === val.fromStopSequence &&
          other.delaySeconds === val.delaySeconds
        );
      })
    ) {
      return;
    }
    this.#delays = next;
    this.#changed();
  }

  delayFor(mode: TransitMode, trip: number, day: number): PlaybackDelay | null {
    return this.#delays?.get(`${mode}:${trip}:${day}`) ?? null;
  }

  // --- questions ------------------------------------------------------------------------------

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly view = (): PlaybackView => this.#view;

  /** Calls back with the instant of every drawn frame, so that nothing else needs a clock. */
  onFrame(follower: (instant: number) => void): () => void {
    this.#followers.add(follower);
    this.#stale = true;
    return () => this.#followers.delete(follower);
  }

  /** Draw again, although neither time nor vehicles have changed. */
  redraw(): void {
    this.#stale = true;
  }

  timetable(mode: TransitMode): Timetable | undefined {
    return this.#loaded.get(mode)?.evaluator.timetable;
  }

  stopIndex(mode: TransitMode): StopIndex | undefined {
    return this.#loaded.get(mode)?.stops;
  }

  journey({ mode, trip, day }: TripRef): Journey | null {
    const timetable = this.timetable(mode);
    const { calendar } = this.#view;
    if (!timetable || !calendar) return null;
    const base = describeJourney(timetable, calendar, trip, day);
    if (!base) return null;
    const delay = this.delayFor(mode, trip, day);
    if (!delay) return base;
    const shiftMs = delay.delaySeconds * 1000;
    const calls = base.calls.map((call, idx) => {
      if (delay.fromStopSequence === 0) {
        return { ...call, arrival: call.arrival + shiftMs, departure: call.departure + shiftMs };
      }
      if (idx < delay.fromStopSequence) return call;
      if (idx === delay.fromStopSequence) {
        return { ...call, departure: call.departure + shiftMs };
      }
      return { ...call, arrival: call.arrival + shiftMs, departure: call.departure + shiftMs };
    });
    return { ...base, calls, origin: calls[0]!, destination: calls[calls.length - 1]! };
  }

  /** Current position of a trip, or `null` when it is not running or has no path here. */
  #place({ mode, trip, day }: TripRef, instant: number): Place | null {
    if (this.isCanceled(mode, trip, day)) return null;
    const evaluator = this.#loaded.get(mode)?.evaluator;
    const { calendar } = this.#view;
    if (!evaluator || !calendar) return null;
    const { trips, journeys, profiles, routes } = evaluator.timetable;
    const journey = trips.journey[trip]!;
    if (routes[journeys.route[journey]!]!.onRequest) return null;
    const rawElapsed = (instant - calendar.origin(day)) / 1000 - trips.start[trip]! * 60;
    const delay = this.delayFor(mode, trip, day);
    const elapsed = delay
      ? adjustedElapsed(evaluator.timetable, trip, rawElapsed, delay)
      : rawElapsed;
    if (elapsed === null) return null;
    const last = profiles.first[journeys.profile[journey]! + 1]! - 1;
    if (elapsed < 0 || elapsed >= profiles.arrival[last]!) return null;
    const place: Place = { x: 0, y: 0, heading: 0, state: 0 };
    return evaluator.locate(trip, elapsed, place) ? place : null;
  }

  /** The drawn vehicle nearest to a point, both in Web Mercator units relative to `ORIGIN`. */
  pick(x: number, y: number, reach: number): (TripRef & { standing: boolean }) | null {
    let best = reach * reach;
    let found: (TripRef & { standing: boolean }) | null = null;
    for (const { mode, snapshot } of this.#shownSnapshots()) {
      for (let row = 0; row < snapshot.count; row++) {
        const distance = (snapshot.x[row]! - x) ** 2 + (snapshot.y[row]! - y) ** 2;
        if (distance < best) {
          best = distance;
          const standing = snapshot.state[row] === 1;
          found = { mode, trip: snapshot.trip[row]!, day: snapshot.day[row]!, standing };
        }
      }
    }
    return found;
  }

  // --- frame loop -----------------------------------------------------------------------------

  readonly #onFrame = (now: number): void => {
    this.#frame = requestAnimationFrame(this.#onFrame);
    const clock = this.#clock;
    if (!clock) return;
    const wasPlaying = clock.playing;
    const instant = clock.tick(now);
    // The clock stops by itself at the end of the timetable.
    if (clock.playing !== wasPlaying) this.#stale = true;
    if (!this.#stale && (!clock.playing || now - this.#lastDraw < this.#interval(clock))) return;
    const stale = this.#stale;
    this.#stale = false;
    this.#lastDraw = now;

    const publish = stale || now - this.#lastView >= VIEW_INTERVAL_MS;
    const totals: Partial<Record<TransitMode, Totals>> = {};
    for (const [mode, { evaluator, snapshot }] of this.#loaded) {
      // Hidden modes only need new totals, and those are not needed every frame.
      if (this.#shown.has(mode) || publish) {
        const count = evaluator.snapshot(instant, snapshot);
        if (this.#canceled || this.#delays) {
          let kept = 0;
          for (let row = 0; row < snapshot.count; row++) {
            const trip = snapshot.trip[row]!;
            const day = snapshot.day[row]!;
            const key = `${mode}:${trip}:${day}`;
            if (this.#canceled?.has(key) || this.#delays?.has(key)) {
              if (snapshot.state[row] === MOVING) count.moving = Math.max(0, count.moving - 1);
              else count.standing = Math.max(0, count.standing - 1);
              continue;
            }
            if (kept !== row) {
              snapshot.trip[kept] = trip;
              snapshot.day[kept] = day;
              snapshot.x[kept] = snapshot.x[row]!;
              snapshot.y[kept] = snapshot.y[row]!;
              snapshot.heading[kept] = snapshot.heading[row]!;
              snapshot.state[kept] = snapshot.state[row]!;
            }
            kept++;
          }
          snapshot.count = kept;

          if (this.#delays) {
            for (const delay of this.#delays.values()) {
              if (delay.mode !== mode) continue;
              if (this.#canceled?.has(`${mode}:${delay.trip}:${delay.day}`)) continue;
              const delayedPlace = this.#place({ mode, trip: delay.trip, day: delay.day }, instant);
              if (!delayedPlace) continue;
              if (snapshot.count === snapshot.trip.length) grow(snapshot);
              const row = snapshot.count++;
              snapshot.trip[row] = delay.trip;
              snapshot.day[row] = delay.day;
              snapshot.x[row] = delayedPlace.x;
              snapshot.y[row] = delayedPlace.y;
              snapshot.heading[row] = delayedPlace.heading;
              snapshot.state[row] = delayedPlace.state;
              if (delayedPlace.state === MOVING) count.moving++;
              else count.standing++;
            }
          }
        }
        totals[mode] = count;
      }
    }
    const place = this.#selected && this.#place(this.#selected, instant);
    const timetable = this.#selected && this.timetable(this.#selected.mode);
    this.#stage?.draw(
      [...this.#shownSnapshots()],
      place && this.#selected && timetable ? { ...this.#selected, place, timetable } : null,
    );
    if (place && this.#following) this.#stage?.follow(place);
    for (const follower of this.#followers) follower(instant);
    if (publish) {
      this.#lastView = now;
      this.#publish({ instant, playing: clock.playing, speed: clock.speed, totals });
    }
  };

  /** Skip frames in which even the fastest train would move less than a quarter of a pixel. */
  #interval(clock: PlaybackClock): number {
    if (this.#options.reducedMotion) return 1000;
    const metres = 0.25 * (this.#stage?.metresPerPixel() ?? 100);
    return Math.min(VIEW_INTERVAL_MS, (metres / (TOP_SPEED_MS * clock.speed)) * 1000);
  }

  *#shownSnapshots(): Iterable<ShownSnapshot> {
    // Buses are the most numerous, so they are drawn first and end up below the others.
    for (const mode of ["bus", "cableway", "ferry", "tram", "rail"] as const) {
      const entry = this.#loaded.get(mode);
      if (entry && this.#shown.has(mode)) {
        yield { mode, snapshot: entry.snapshot, timetable: entry.evaluator.timetable };
      }
    }
  }

  /** A hidden page gets no frames. Pause there, so that nobody returns to a different day. */
  readonly #onVisibility = (): void => {
    if (document.hidden) {
      this.#resumeOnReturn = this.#clock?.playing ?? false;
      this.pause();
    } else if (this.#resumeOnReturn) {
      this.#resumeOnReturn = false;
      this.play();
    }
  };

  #setMode(mode: TransitMode, state: ModeState): void {
    this.#publish({ modes: { ...this.#view.modes, [mode]: state } });
    this.#stale = true;
  }

  /** Controls answer at once instead of at the next regular update. */
  #changed(): void {
    this.#stale = true;
    if (this.#clock) {
      this.#publish({
        instant: this.#clock.at(performance.now()),
        playing: this.#clock.playing,
        speed: this.#clock.speed,
      });
    }
  }

  #publish(change: Partial<PlaybackView>): void {
    this.#view = { ...this.#view, ...change };
    for (const listener of this.#listeners) listener();
  }
}

const covers = (calendar: ServiceCalendar, day: number) => day >= 0 && day < calendar.dayCount;

/**
 * Maps real elapsed seconds since scheduled trip start to effective profile seconds under a
 * non-mutating delay or intermediate departure hold, or `null` when not running.
 */
function adjustedElapsed(
  timetable: Timetable,
  trip: number,
  rawElapsed: number,
  delay: PlaybackDelay,
): number | null {
  const { trips, journeys, profiles } = timetable;
  const profile = journeys.profile[trips.journey[trip]!]!;
  const first = profiles.first[profile]!;
  const last = profiles.first[profile + 1]! - 1;
  const duration = profiles.arrival[last]!;
  const shift = delay.delaySeconds;
  if (rawElapsed < 0 || rawElapsed >= duration + shift) return null;
  if (delay.fromStopSequence === 0) {
    const shifted = rawElapsed - shift;
    return shifted >= 0 && shifted < duration ? shifted : null;
  }
  const holdRow = first + delay.fromStopSequence;
  if (holdRow > last) return rawElapsed < duration ? rawElapsed : null;
  const holdArrival = profiles.arrival[holdRow]!;
  const holdDeparture = profiles.departure[holdRow]!;
  if (rawElapsed < holdDeparture) return rawElapsed;
  if (rawElapsed < holdDeparture + shift) return holdArrival;
  const shifted = rawElapsed - shift;
  return shifted < duration ? shifted : null;
}
