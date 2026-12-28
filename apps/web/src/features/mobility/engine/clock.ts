/**
 * The playback clock: the only source of simulated time.
 *
 * It stores one fixed point (this simulated instant belongs to that real instant) and derives
 * everything from it, so the frame rate cannot change the result. Pausing, seeking and changing speed
 * set a new fixed point.
 */
export const SPEEDS = [1, 10, 30, 60, 120, 300] as const;

/**
 * A frame that comes later than this was held up, for example by a sleeping computer. Time then
 * continues from the last frame instead of leaping ahead.
 */
const LONGEST_FRAME_MS = 1000;

export class PlaybackClock {
  readonly start: number;
  readonly end: number;
  #instant: number;
  #real = 0;
  #last = 0;
  #speed = 1;
  #playing = false;

  /** `end` is exclusive: the last instant shown lies just before it. */
  constructor(start: number, end: number, instant: number) {
    this.start = start;
    this.end = end - 1;
    this.#instant = this.#clamp(instant);
  }

  get playing(): boolean {
    return this.#playing;
  }

  get speed(): number {
    return this.#speed;
  }

  /** Simulated instant at a real time from `performance.now()`. Does not change the clock. */
  at(real: number): number {
    if (!this.#playing) return this.#instant;
    return this.#clamp(this.#instant + Math.max(0, real - this.#real) * this.#speed);
  }

  /** Call once per frame. Returns the simulated instant to show. */
  tick(real: number): number {
    if (!this.#playing) return this.#instant;
    if (real - this.#last > LONGEST_FRAME_MS) this.#fix(this.at(this.#last), real);
    this.#last = real;
    const instant = this.at(real);
    if (instant >= this.end) this.pause(real);
    return instant;
  }

  play(real: number): void {
    if (this.#playing || this.#instant >= this.end) return;
    this.#playing = true;
    this.#fix(this.#instant, real);
  }

  pause(real: number): void {
    this.#fix(this.at(real), real);
    this.#playing = false;
  }

  seek(instant: number, real: number): void {
    this.#fix(this.#clamp(instant), real);
  }

  setSpeed(speed: number, real: number): void {
    this.#fix(this.at(real), real);
    this.#speed = speed;
  }

  #fix(instant: number, real: number): void {
    this.#instant = instant;
    this.#real = real;
    this.#last = real;
  }

  #clamp(instant: number): number {
    return Math.min(this.end, Math.max(this.start, instant));
  }
}
