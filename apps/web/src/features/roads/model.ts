/**
 * Connects the simulated cars to the population, the playback clock and the map.
 *
 * Drives are trips the population already makes. The cars themselves live in a worker, which is asked
 * for the next moment before the present one is over. There is no second clock and no routing.
 */
import type { BBox, RoadManifest } from "../../domain/contracts";
import { DataError, dataUrl } from "../../domain/load";
import { mercator, ORIGIN } from "../mobility/data/timetable";
import { MOVING as MOVES, STANDING, type Place } from "../mobility/engine/evaluate";
import type { Playback } from "../mobility/playback";
import type { Person } from "../population/engine/person";
import type { Population } from "../population/model";
import { loadRoadManifest } from "./data/load";
import { locate, type Drive, type Position } from "./engine/drive";
import { MOVING, type Box, type Frame, type RunName } from "./engine/fleet";
import type { Painted, RoadFacts, RoadMeasure } from "./engine/host";
import { startWorker, type FleetService } from "./engine/remote";

export const MINUTE_MS = 60_000;
export const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const VIEW_INTERVAL_MS = 200;
/** Real time between two moments the worker is asked for. The map moves cars between them. */
const TICK_MS = 100;
/** The next hour is asked for this long before the clock reaches it, at the shown speed. */
const AHEAD_MS = 15_000;
/** A drive that should be over by the plan is still looked up for this long. */
const LATE_MS = 45 * MINUTE_MS;
/** Cars this far outside the map are kept ready, as a share of its size. */
const MARGIN = 0.15;
/** Waits change slowly, so their colours are renewed only this often in model time. */
const WAIT_STEP_MS = 5 * MINUTE_MS;

export type FileState = "loading" | "ready" | "failed";

export type RoadsNow = { driving: number; waiting: number };

export type RoadsView = {
  /** `absent` when this copy of the atlas was published without the cars. */
  status: "idle" | "loading" | "ready" | "failed" | "absent";
  manifest: RoadManifest | null;
  /** By hour of the day. */
  hours: Readonly<Record<number, FileState>>;
  run: RunName;
  /** `null` without a model for the day, or while the hour is not there. */
  now: RoadsNow | null;
  /** Why the day has no model, if it has none. */
  closed: "weekend" | "holiday" | null;
  /** The shown hour is there. Without it, an empty road says nothing. */
  known: boolean;
  /** Grows whenever a single drive has arrived. */
  drives: number;
};

/** Class per direction of a segment, 0 where nobody comes or waits. */
export type RoadClasses = Painted;

export interface RoadStage {
  drawCrowd(frame: Frame | null, now: number): void;
  drawCar(place: Place | null): void;
  paintRoads(classes: RoadClasses | null): void;
  zoom(): number;
  follow(place: Place): void;
}

/** One trip of a driver that is made by car, as the plan has it. Minutes of the day. */
export type PlannedDrive = { trip: number; departure: number; arrival: number };

export class Roads {
  readonly #playback: Playback;
  readonly #population: Population;
  readonly #start: () => FleetService;
  readonly #listeners = new Set<() => void>();
  #view: RoadsView = {
    status: "idle",
    manifest: null,
    hours: {},
    run: "jams",
    now: null,
    closed: null,
    known: false,
    drives: 0,
  };
  #service: FleetService | null = null;
  #stage: RoadStage | null = null;
  #abort: AbortController | null = null;
  #unsubscribe: (() => void)[] = [];
  #wanted: "nothing" | "manifest" | "everything" = "nothing";
  #asked = false;
  #open = false;
  #cars = false;
  #measure: RoadMeasure | null = null;
  #driver: number | null = null;
  #following = false;
  #look: { box: BBox; zoom: number } | null = null;
  #box: Box = WORLD;
  #turn = 0;
  #lastView = -Infinity;
  #frame: Frame | null = null;
  #next: Frame | null = null;
  #waiting = false;
  /** Counts what makes frames useless: another view, run or part of the map. */
  #epoch = 0;
  #painted: string | null = null;
  readonly #drives = new Map<string, Drive | "loading" | "missing">();

  constructor(playback: Playback, population: Population, start: () => FleetService = startWorker) {
    this.#playback = playback;
    this.#population = population;
    this.#start = start;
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
    this.#service?.close();
    this.#service = null;
    this.#drives.clear();
    this.#dropFrames();
    // A strict-mode restart has to be able to load again.
    this.#asked = this.#view.manifest !== null;
    const { status } = this.#view;
    this.#publish({
      hours: {},
      known: false,
      ...(status === "loading" || status === "ready" ? { status: "idle" as const } : {}),
    });
  }

  /** Learn whether there are cars, and where everybody of the population is found. */
  prepare(): void {
    if (this.#wanted === "nothing") this.#wanted = "manifest";
    this.#advance();
  }

  /** Load the roads as soon as the population is there. */
  open(): void {
    this.#wanted = "everything";
    this.#population.open();
    this.#advance();
  }

  /** Request whatever failed again. */
  retry(): void {
    this.#publish({
      hours: Object.fromEntries(
        Object.entries(this.#view.hours).filter(([, state]) => state !== "failed"),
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
      this.#stage?.drawCrowd(null, 0);
      this.#stage?.drawCar(null);
      this.#stage?.paintRoads(null);
    }
    this.#stage = stage;
    this.#painted = null;
    this.#playback.redraw();
  }

  /** Whether the view is open, and what the map shows then. A selected car is shown in any case. */
  show(shown: { open: boolean; cars: boolean; measure: RoadMeasure | null }): void {
    this.#open = shown.open;
    this.#cars = shown.cars;
    this.#measure = shown.measure;
    this.#painted = null;
    this.#dropFrames();
    this.#refresh();
  }

  look(box: BBox, zoom: number): void {
    this.#look = { box, zoom };
    this.#box = around(box);
    // Frames hold only what was in view.
    this.#dropFrames();
    this.#playback.redraw();
  }

  /** The other run has the same cars, starts and routes, but nobody is in the way. */
  setRun(run: RunName): void {
    if (run === this.#view.run) return;
    this.#publish({ run });
    this.#dropFrames();
    this.#refresh();
  }

  select(driver: number | null): void {
    this.#driver = driver;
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

  /** Cars on the road by minute of the day. */
  get course(): readonly number[] | null {
    const { manifest, run } = this.#view;
    return manifest && (run === "jams" ? manifest.course : manifest.courseFree);
  }

  /** Milliseconds since midnight of the modelled day, or `null` without a model. */
  clock(instant: number): number | null {
    const minute = this.#population.minuteAt(instant);
    return minute === null ? null : Math.floor(minute * MINUTE_MS);
  }

  /** The drives of a resident, or `null` while the resident is not loaded. */
  drivesOf(person: Person): PlannedDrive[] | null {
    if (person.driven === null) return null;
    let trip = -1;
    return person.episodes.flatMap((episode) => {
      if (episode.kind !== "trip") return [];
      trip++;
      return person.driven?.[trip]
        ? [{ trip, departure: episode.start, arrival: episode.end }]
        : [];
    });
  }

  /** The drive that is under way, comes next, or was the last one, by the plan. */
  driveAt(person: Person, clock: number | null): PlannedDrive | null {
    const all = this.drivesOf(person) ?? [];
    const next = all.find((planned) => {
      const drive = this.#drives.get(`${person.person}/${planned.trip}`);
      const end = planned.arrival * MINUTE_MS;
      const over =
        typeof drive === "object"
          ? Math.max(end, drive[this.#view.run].arrival)
          : // Until the drive is there, it may well be late.
            end + (drive === "missing" ? 0 : LATE_MS);
      return clock === null || clock < over;
    });
    return next ?? all.at(-1) ?? null;
  }

  /** A drive in full, if it is there. */
  drive(person: number, trip: number): Drive | null {
    const drive = this.#drives.get(`${person}/${trip}`);
    return typeof drive === "object" ? drive : null;
  }

  locate(drive: Drive, clock: number): Position {
    return locate(drive, clock, this.#view.run);
  }

  road(edge: number, clock: number | null): Promise<RoadFacts | null> {
    if (!this.#service) return Promise.resolve(null);
    const hour = clock === null ? null : hourOf(clock);
    return this.#service.road({ edge, hour, now: clock ?? 0 });
  }

  /** Somebody on the road now, in view if possible. */
  async another(instant: number): Promise<number | null> {
    const clock = this.clock(instant);
    if (clock === null || !this.#service) return null;
    const { box, zoom } = this.#look ?? {};
    const query = {
      hour: hourOf(clock),
      run: this.#view.run,
      now: clock,
      box: box && zoom !== undefined && zoom >= 9 ? toBox(box) : null,
    };
    let found = await this.#service.pick({ ...query, turn: this.#turn++ });
    // Whoever is selected already would look like a button that does nothing.
    if (found?.person === this.#driver) {
      found = await this.#service.pick({ ...query, turn: this.#turn++ });
    }
    return found?.person ?? null;
  }

  /** The minute with the most cars on the road. */
  busiest(): number {
    const { course } = this;
    return course ? course.indexOf(Math.max(...course)) : 0;
  }

  /** The driver of the drawn car nearest to a point, in Web Mercator units relative to `ORIGIN`. */
  pick(x: number, y: number, reach: number): number | null {
    const frame = this.#frame;
    if (!frame || !this.#open || !this.#cars) return null;
    const clock = this.clock(this.#playback.view().instant) ?? frame.from;
    const mix = mixOf(frame, clock);
    let best = reach * reach;
    let found: number | null = null;
    for (let car = 0; car < frame.count; car++) {
      const [x0, y0] = [frame.places[car * 4]!, frame.places[car * 4 + 1]!];
      const dx = x0 + (frame.places[car * 4 + 2]! - x0) * mix - x;
      const dy = y0 + (frame.places[car * 4 + 3]! - y0) * mix - y;
      const distance = dx * dx + dy * dy;
      if (distance < best) {
        best = distance;
        found = frame.person[car]!;
      }
    }
    return found;
  }

  // --- loading --------------------------------------------------------------------------------

  readonly #advance = (): void => {
    const loaded = this.#population.loaded;
    const signal = this.#abort?.signal;
    if (this.#wanted === "nothing" || !loaded || !signal || signal.aborted) return;
    const fail = (error: unknown) => {
      if (signal.aborted) return;
      console.error(error);
      this.#asked = this.#view.manifest !== null;
      this.#publish({ status: "failed" });
    };
    const { manifest, status } = this.#view;
    if (!manifest) {
      if (this.#asked || status === "failed" || status === "absent") return;
      this.#asked = true;
      loadRoadManifest(loaded.records, signal).then((found) => {
        if (!found) {
          this.#publish({ status: "absent" });
          return;
        }
        this.#population.setEverybody(found.people);
        this.#publish({ manifest: found });
        this.#advance();
      }, fail);
      return;
    }
    if (this.#wanted !== "everything" || status !== "idle") return;
    this.#publish({ status: "loading" });
    const load = async () => {
      const service = (this.#service ??= this.#start());
      const opened = await service.open({
        network: dataUrl(manifest.networkPath),
        delays: dataUrl(manifest.delaysPath),
      });
      signal.throwIfAborted();
      if (opened.buildId !== manifest.buildId || opened.segments !== manifest.segments) {
        throw new DataError("the roads belong to another build of the cars");
      }
      this.#publish({ status: "ready" });
      this.#refresh();
    };
    load().catch(fail);
  };

  #require(hour: number): FileState | undefined {
    const { manifest, hours, status } = this.#view;
    const info = manifest?.hours.find((entry) => entry.hour === hour);
    // Nobody drives in an hour without a file.
    if (!info || status !== "ready" || !this.#service) return info ? undefined : "ready";
    if (hours[hour] !== undefined) return hours[hour];
    const signal = this.#abort?.signal;
    const set = (state: FileState) => {
      if (signal?.aborted) return;
      this.#publish({ hours: { ...this.#view.hours, [hour]: state } });
      this.#painted = null;
      this.#refresh();
    };
    this.#publish({ hours: { ...hours, [hour]: "loading" } });
    this.#service
      .load({ hour, cars: dataUrl(info.cars), use: dataUrl(info.use) })
      .then(() => this.#forget(hour))
      .then(
        () => {
          set("ready");
        },
        (error: unknown) => {
          if (!signal?.aborted) console.error(error);
          set("failed");
        },
      );
    return "loading";
  }

  /** Hours far from the clock make room for the one that has just arrived. */
  async #forget(hour: number): Promise<void> {
    const clock = this.clock(this.#playback.view().instant);
    const now = clock === null ? hour : hourOf(clock);
    const kept = await this.#service?.keep([hour, now, now + 1]);
    if (!kept) return;
    const { hours } = this.#view;
    this.#publish({
      hours: Object.fromEntries(
        Object.entries(hours).filter(
          ([key, state]) => state !== "ready" || kept.includes(Number(key)),
        ),
      ),
    });
  }

  /** Ask for the selected drive. A car that came back late starts in a later hour than planned. */
  #requireDrive(person: number, planned: PlannedDrive): void {
    const key = `${person}/${planned.trip}`;
    if (this.#drives.has(key) || !this.#service) return;
    const first = hourOf(planned.departure * MINUTE_MS);
    for (let hour = first; hour < Math.min(24, first + 4); hour++) {
      const state = this.#require(hour);
      if (state === "failed") continue;
      if (state !== "ready") return;
      if (this.#missing.has(`${key}@${hour}`)) continue;
      this.#drives.set(key, "loading");
      const service = this.#service;
      service.drive({ hour, person, trip: planned.trip }).then(
        (drive) => {
          if (service !== this.#service) return;
          if (drive) this.#drives.set(key, drive);
          else {
            this.#missing.add(`${key}@${hour}`);
            this.#drives.delete(key);
          }
          this.#publish({ drives: this.#view.drives + 1 });
          this.#playback.redraw();
        },
        (error: unknown) => {
          console.error(error);
        },
      );
      return;
    }
    this.#drives.set(key, "missing");
    this.#publish({ drives: this.#view.drives + 1 });
  }
  readonly #missing = new Set<string>();

  // --- drawing --------------------------------------------------------------------------------

  #refresh(): void {
    this.#lastView = -Infinity;
    this.#playback.redraw();
  }

  #dropFrames(): void {
    this.#epoch++;
    this.#next = null;
    this.#waiting = false;
  }

  readonly #onFrame = (instant: number): void => {
    const stage = this.#stage;
    if (this.#view.status !== "ready") return;
    const clock = this.clock(instant);
    if (clock === null) {
      this.#frame = null;
      stage?.drawCrowd(null, 0);
      stage?.drawCar(null);
      if (this.#painted !== "") stage?.paintRoads(null);
      this.#painted = "";
      this.#tell(null, false, this.#population.closedAt(instant));
      return;
    }
    const hour = hourOf(clock);
    const hasHour = this.#view.manifest?.hours.some((entry) => entry.hour === hour) ?? false;
    const { playing, speed } = this.#playback.view();
    const active = this.#open || this.#driver !== null;
    const state = active ? this.#require(hour) : undefined;
    const known = state === "ready";
    if (active && playing && hourOf(clock + AHEAD_MS * speed) !== hour && hour < 23) {
      this.#require(hour + 1);
    }

    if (this.#open && known && hasHour) this.#advanceCrowd(clock, playing ? speed : 0);
    else {
      this.#frame = null;
      this.#dropFrames();
    }
    stage?.drawCrowd(this.#open && this.#cars ? this.#frame : null, clock);
    this.#drawSelected(clock);
    this.#paint(clock, known, hasHour);
    this.#tell(
      this.#open && known
        ? hasHour
          ? this.#frame && { driving: this.#frame.driving, waiting: this.#frame.waiting }
          : { driving: 0, waiting: 0 }
        : null,
      known,
      null,
    );
  };

  /** Swap to the next pair of moments when the present one is over, and ask for the one after it. */
  #advanceCrowd(clock: number, speed: number): void {
    const fits = (frame: Frame | null) =>
      frame !== null &&
      clock >= frame.from &&
      (frame.to > frame.from ? clock <= frame.to : clock === frame.from);
    if (!fits(this.#frame) && fits(this.#next)) {
      this.#frame = this.#next;
      this.#next = null;
    }
    if (this.#waiting) return;
    const step = speed * TICK_MS;
    const current = this.#frame;
    let from = clock;
    if (fits(current) && this.#drawnEpoch === this.#epoch) {
      if (speed === 0) return;
      if (this.#next) return;
      from = current!.to;
      if (hourOf(from) !== hourOf(clock)) return;
    }
    const hour = hourOf(from);
    // The files of an hour know nothing about the next one.
    const to = Math.min(from + step, (hour + 1) * HOUR_MS - 1, DAY_MS - 1);
    this.#request(hour, Math.floor(from), Math.floor(to));
  }
  #drawnEpoch = -1;

  #request(hour: number, from: number, to: number): void {
    const epoch = this.#epoch;
    this.#waiting = true;
    this.#service
      ?.frame({ hour, run: this.#view.run, from, to, box: this.#cars ? this.#box : NOWHERE })
      .then(
        (frame) => {
          if (epoch !== this.#epoch) return;
          this.#waiting = false;
          if (!frame) return;
          if (this.#drawnEpoch === epoch && this.#frame && frame.from >= this.#frame.to) {
            this.#next = frame;
          } else {
            this.#frame = frame;
            this.#next = null;
            this.#drawnEpoch = epoch;
          }
          // While the clock stands still, no later frame would tell the new numbers.
          if (from === to) this.#refresh();
          else this.#playback.redraw();
        },
        (error: unknown) => {
          if (epoch === this.#epoch) this.#waiting = false;
          console.error(error);
        },
      );
  }

  #drawSelected(clock: number): void {
    const stage = this.#stage;
    const person = this.#driver === null ? null : this.#population.person(this.#driver);
    const planned = person && this.driveAt(person, clock);
    if (!person || !planned) {
      stage?.drawCar(null);
      return;
    }
    const drive = this.drive(person.person, planned.trip);
    if (!drive) {
      this.#requireDrive(person.person, planned);
      stage?.drawCar(null);
      return;
    }
    const position = this.locate(drive, clock);
    const running = clock >= drive.start && clock < drive[this.#view.run].arrival;
    const place: Place = {
      x: position.x,
      y: position.y,
      heading: position.heading,
      state: running && position.state === MOVING ? MOVES : STANDING,
    };
    stage?.drawCar(place);
    if (this.#following && running) stage?.follow(place);
  }

  #paint(clock: number, known: boolean, hasHour: boolean): void {
    const stage = this.#stage;
    if (!stage || !this.#service) return;
    const measure = this.#open && known && hasHour ? this.#measure : null;
    const step = measure === "wait" ? Math.floor(clock / WAIT_STEP_MS) : hourOf(clock);
    const key =
      measure === null
        ? ""
        : `${measure}/${step}/${this.#epoch}/${Math.floor(this.#look?.zoom ?? 0)}`;
    if (key === this.#painted) return;
    this.#painted = key;
    if (measure === null) {
      stage.paintRoads(null);
      return;
    }
    this.#service
      .paint({
        hour: hourOf(clock),
        measure,
        now: clock,
        box: this.#box,
        zoom: this.#look?.zoom ?? 7,
      })
      .then(
        (classes) => {
          if (key === this.#painted && classes) stage.paintRoads(classes);
        },
        (error: unknown) => {
          console.error(error);
        },
      );
  }

  #tell(now: RoadsNow | null, known: boolean, closed: RoadsView["closed"]): void {
    const time = performance.now();
    const before = this.#view;
    const changed =
      known !== before.known ||
      closed !== before.closed ||
      (now === null) !== (before.now === null);
    if (!changed && this.#playback.view().playing && time - this.#lastView < VIEW_INTERVAL_MS) {
      return;
    }
    this.#lastView = time;
    if (!changed && now?.driving === before.now?.driving && now?.waiting === before.now?.waiting) {
      return;
    }
    this.#publish({ now, known, closed });
  }

  #publish(change: Partial<RoadsView>): void {
    this.#view = { ...this.#view, ...change };
    for (const listener of this.#listeners) listener();
  }
}

export const hourOf = (clock: number): number => Math.min(23, Math.floor(clock / HOUR_MS));

const mixOf = (frame: Frame, clock: number): number =>
  frame.to > frame.from
    ? Math.min(1, Math.max(0, (clock - frame.from) / (frame.to - frame.from)))
    : 0;

const WORLD: Box = { left: -1, top: -1, right: 1, bottom: 1 };
const NOWHERE: Box = { left: 9, top: 9, right: 9, bottom: 9 };

function toBox([west, south, east, north]: BBox): Box {
  const [a, b] = [mercator(west, north), mercator(east, south)];
  return {
    left: a.x - ORIGIN.x,
    top: a.y - ORIGIN.y,
    right: b.x - ORIGIN.x,
    bottom: b.y - ORIGIN.y,
  };
}

function around(bounds: BBox): Box {
  const { left, top, right, bottom } = toBox(bounds);
  const [width, height] = [(right - left) * MARGIN, (bottom - top) * MARGIN];
  return { left: left - width, top: top - height, right: right + width, bottom: bottom + height };
}
