/**
 * Connects the fictional population to the playback clock and the map.
 *
 * Nothing is loaded before the population is opened for the first time. There is no second clock:
 * every state is computed from the instant of the playback.
 */
import type { Atlas } from "../../domain/atlas";
import type { PopulationManifest } from "../../domain/contracts";
import type { Playback } from "../mobility/playback";
import { loadPopulationManifest, loadRecords } from "./data/load";
import type { PopulationRecords } from "./data/records";
import { modelDay, nearestModelDay, type ModelDay } from "./engine/day";
import { FlowIndex } from "./engine/flows";
import { describePerson, type Person } from "./engine/person";
import { PresenceEvaluator, type Presence } from "./engine/presence";
import { classOf, measureInfo, measureValues, residentWeights, type Measure } from "./measures";

export type PopulationStatus = "idle" | "loading" | "ready" | "failed";

export type PopulationView = {
  status: PopulationStatus;
  manifest: PopulationManifest | null;
  /** `null` until the clock and the population are both there. */
  day: ModelDay | null;
  /** The state at the minute of `day`. The object is new for every minute. */
  presence: Presence | null;
};

/** What the map has to colour: a class per commune, or `null` to clear all colours. */
export interface CommuneStage {
  colourCommunes(classes: ReadonlyMap<string, number> | null): void;
}

export type LoadedPopulation = {
  records: PopulationRecords;
  presence: PresenceEvaluator;
  flows: FlowIndex;
  /** Thousandths of residents by commune. */
  residents: Float64Array;
  /** Residents of the country by minute and state. */
  course: Float64Array;
  /** Entity id of each commune. */
  ids: readonly string[];
  zoneOf: ReadonlyMap<string, number>;
};

export class Population {
  readonly #playback: Playback;
  readonly #listeners = new Set<() => void>();
  #view: PopulationView = { status: "idle", manifest: null, day: null, presence: null };
  #loaded: LoadedPopulation | null = null;
  #excluded: ReadonlySet<string> = new Set();
  #abort: AbortController | null = null;
  #stage: CommuneStage | null = null;
  #measure: Measure | null = null;
  #closed = false;
  #atlas: Atlas | null = null;
  #land: Float64Array | null = null;
  /** The calendar day asked for last. Weekdays with a model never have a clock change. */
  #span: { start: number; end: number; modelled: boolean } | null = null;
  #unsubscribe: (() => void) | null = null;

  constructor(playback: Playback) {
    this.#playback = playback;
  }

  // --- lifecycle ------------------------------------------------------------------------------

  start(): void {
    this.#unsubscribe = this.#playback.subscribe(this.#follow);
  }

  stop(): void {
    this.#unsubscribe?.();
    this.#abort?.abort();
    // A strict-mode restart has to be able to load again.
    if (this.#view.status === "loading") this.#publish({ status: "idle" });
  }

  /** Load the population unless it is there or on its way. Also asks again after a failure. */
  open(): void {
    if (this.#view.status === "loading" || this.#view.status === "ready") return;
    const abort = new AbortController();
    this.#abort = abort;
    this.#publish({ status: "loading" });
    this.#load(abort.signal).catch((error: unknown) => {
      if (abort.signal.aborted) return;
      console.error(error);
      this.#publish({ status: "failed" });
    });
  }

  async #load(signal: AbortSignal): Promise<void> {
    const manifest = await loadPopulationManifest(signal);
    signal.throwIfAborted();
    const records = await loadRecords(manifest, signal);
    signal.throwIfAborted();
    const presence = new PresenceEvaluator(records);
    const ids = Array.from(records.zone.number, (number) => `municipality:${number}`);
    this.#loaded = {
      records,
      presence,
      flows: new FlowIndex(records),
      residents: residentWeights(records),
      course: presence.course(),
      ids,
      zoneOf: new Map(ids.map((id, zone) => [id, zone])),
    };
    this.#excluded = new Set(manifest.excludedDates);
    this.#publish({ status: "ready", manifest });
    if (!this.#playback.view().calendar) this.#paint();
    else this.#follow();
  }

  // --- what is shown --------------------------------------------------------------------------

  attach(stage: CommuneStage | null): void {
    this.#stage = stage;
    this.#paint();
  }

  /** The measure on the map, or `null` while the population is not shown. */
  show(measure: Measure | null): void {
    this.#measure = measure;
    this.#closed = measure === null;
    if (measure !== null) {
      this.open();
      const previous = this.#view;
      this.#follow();
      if (previous !== this.#view) return;
    }
    this.#paint();
  }

  /** Areas come from the place index, which loads by itself. */
  setAtlas(atlas: Atlas | null): void {
    this.#atlas = atlas;
    this.#land = null;
    this.#paint();
  }

  // --- questions ------------------------------------------------------------------------------

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly view = (): PopulationView => this.#view;

  get loaded(): LoadedPopulation | null {
    return this.#loaded;
  }

  person(number: number): Person | null {
    return this.#loaded && describePerson(this.#loaded.records, number);
  }

  /** Minute of the modelled day with its fraction, or `null` when there is no model. */
  minuteAt(instant: number): number | null {
    const { calendar } = this.#playback.view();
    if (!calendar || !this.#loaded) return null;
    if (!this.#span || instant < this.#span.start || instant >= this.#span.end) {
      const day = calendar.dayAt(instant);
      this.#span = {
        start: calendar.midnight(day),
        end: calendar.midnight(day + 1),
        modelled: modelDay(calendar, instant, this.#excluded).modelled,
      };
    }
    return this.#span.modelled ? (instant - this.#span.start) / 60_000 : null;
  }

  /** Why nobody travels at a moment, or `null` on a day with a model. For views besides this one. */
  closedAt(instant: number): "weekend" | "holiday" | null {
    const { calendar } = this.#playback.view();
    if (!calendar || !this.#loaded) return null;
    const day = modelDay(calendar, instant, this.#excluded);
    return day.modelled ? null : day.reason;
  }

  /** Move the clock to the nearest day the model covers, at the same time of day. */
  goToModelDay(): void {
    const { calendar, instant } = this.#playback.view();
    if (!calendar) return;
    const day = nearestModelDay(calendar, calendar.dayAt(instant), this.#excluded);
    if (day === null) return;
    const { hour, minute } = calendar.local(instant);
    this.#playback.seek(calendar.at(day, hour, minute));
  }

  /** Move the clock to a minute of the shown day. */
  goToMinute(minute: number): void {
    const { calendar, instant } = this.#playback.view();
    if (!calendar) return;
    const day = calendar.dayAt(instant);
    this.#playback.seek(calendar.at(day, Math.floor(minute / 60), minute % 60));
  }

  // --- following the clock ----------------------------------------------------------------------

  readonly #follow = (): void => {
    const { calendar, instant } = this.#playback.view();
    if (this.#closed || !this.#loaded || !calendar) return;
    const day = modelDay(calendar, instant, this.#excluded);
    const known = this.#view.day;
    if (sameDay(known, day)) return;
    this.#publish({ day, presence: day.modelled ? this.#loaded.presence.at(day.minute) : null });
    this.#paint();
  };

  #paint(): void {
    if (!this.#stage) return;
    const { presence } = this.#view;
    const loaded = this.#loaded;
    if (this.#measure === null || !loaded || !this.#atlas) {
      this.#stage.colourCommunes(null);
      return;
    }
    // Homes do not depend on the time, so they are shown on days without a model, too.
    if (!presence && this.#measure !== "residents") {
      this.#stage.colourCommunes(null);
      return;
    }
    this.#land ??= landAreas(loaded.ids, this.#atlas);
    const values = measureValues(
      this.#measure,
      presence ?? loaded.presence.at(0),
      loaded.residents,
      this.#land,
    );
    const { breaks } = measureInfo[this.#measure];
    this.#stage.colourCommunes(
      new Map(loaded.ids.map((id, zone) => [id, classOf(values[zone]!, breaks)])),
    );
  }

  #publish(change: Partial<PopulationView>): void {
    this.#view = { ...this.#view, ...change };
    for (const listener of this.#listeners) listener();
  }
}

function sameDay(a: ModelDay | null, b: ModelDay): boolean {
  if (a === null) return false;
  if (a.modelled && b.modelled) return a.minute === b.minute;
  return !a.modelled && !b.modelled && a.reason === b.reason;
}

/** Land area in km². NaN where the place index has none. */
function landAreas(ids: readonly string[], atlas: Atlas): Float64Array {
  return Float64Array.from(ids, (id) => {
    const commune = atlas.get(id);
    return commune?.areaKm2 === undefined ? NaN : commune.areaKm2 - (commune.lakeAreaKm2 ?? 0);
  });
}
