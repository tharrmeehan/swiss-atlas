/** What the three qualities mean, and when buildings are worth loading at all. */
import type { Limits } from "./engine/streamer";

export const QUALITIES = ["performance", "balanced", "high"] as const;
export type Quality = (typeof QUALITIES)[number];
export const DEFAULT_QUALITY: Quality = "balanced";

export const isQuality = (value: string): value is Quality =>
  (QUALITIES as readonly string[]).includes(value);

export type Preset = {
  /** Buildings appear from this zoom on, and stay until the map is zoomed out to the other one. */
  readonly enter: number;
  readonly leave: number;
  /** How far buildings reach, in half diagonals of the window. 1 fills an untilted map. */
  readonly reach: number;
  /** Resolution of the picture of the buildings, as a share of the one of the map. */
  readonly scale: number;
  /** Smooths edges. Only on screens whose pixels are large enough to see them. */
  readonly smooth: boolean;
  readonly limits: Limits;
};

/** The source has one level of detail. Quality is therefore how many buildings, and how sharp. */
export const PRESETS: Readonly<Record<Quality, Preset>> = {
  performance: {
    enter: 15.5,
    leave: 15.1,
    reach: 1.1,
    scale: 0.7,
    smooth: false,
    limits: { requests: 4, triangles: 900_000, kept: 2_500_000 },
  },
  balanced: {
    enter: 15,
    leave: 14.6,
    reach: 1.5,
    scale: 1,
    smooth: true,
    limits: { requests: 8, triangles: 2_500_000, kept: 5_000_000 },
  },
  high: {
    enter: 14.5,
    leave: 14.1,
    reach: 2.2,
    scale: 1,
    smooth: true,
    limits: { requests: 10, triangles: 6_000_000, kept: 10_000_000 },
  },
};

/** `was` keeps the edge from flickering when somebody stops right at it. */
export const closeEnough = (zoom: number, was: boolean, { enter, leave }: Preset): boolean =>
  zoom >= (was ? leave : enter);

/** 0 is the chosen quality. Each step draws less. */
export type Strain = 0 | 1 | 2;

/** A preset under strain. The choice of the visitor stays what it is. */
export function eased(preset: Preset, strain: Strain): Preset {
  if (strain === 0) return preset;
  const { limits } = preset;
  return {
    ...preset,
    smooth: false,
    scale: preset.scale * (strain === 1 ? 0.75 : 0.5),
    limits: strain === 1 ? limits : { ...limits, triangles: limits.triangles / 2 },
  };
}

const FRAMES = 45;
const SLOW_MS = 40;
const FAST_MS = 21;
/** Rounds of fast frames in a row before a step back up. */
const CALM = 6;
/** A longer pause means that nothing had to be drawn. */
const PAUSE_MS = 250;

/**
 * Watches how long frames take while the buildings are drawn anew, and eases them when the map no
 * longer moves smoothly. Judges whole rounds of frames, so that a single hiccup changes nothing.
 */
export class Governor {
  strain: Strain = 0;
  #frames: number[] = [];
  #last = -Infinity;
  #calm = 0;

  /** `true` when the strain has changed. */
  frame(now: number): boolean {
    const took = now - this.#last;
    this.#last = now;
    if (took > PAUSE_MS) return false;
    this.#frames.push(took);
    if (this.#frames.length < FRAMES) return false;
    const middle = this.#frames.sort((a, b) => a - b)[FRAMES >> 1] ?? 0;
    this.#frames = [];
    if (middle > SLOW_MS) {
      this.#calm = 0;
      if (this.strain === 2) return false;
      this.strain++;
      return true;
    }
    this.#calm = middle < FAST_MS ? this.#calm + 1 : 0;
    if (this.#calm < CALM || this.strain === 0) return false;
    this.#calm = 0;
    this.strain--;
    return true;
  }

  reset(): void {
    this.strain = 0;
    this.#frames = [];
    this.#calm = 0;
  }
}
