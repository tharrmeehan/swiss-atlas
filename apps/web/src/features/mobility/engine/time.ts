/**
 * Service days and local time.
 *
 * Instants are milliseconds since 1970. Service times count from "noon minus 12 hours" of the service
 * day, as the GTFS reference defines it. That is midnight on all but two days a year: when the clocks
 * change, it is an hour off, and trips still run at the published wall clock time after the change.
 * The pipeline follows the same rule in `transit/calendar.py`.
 */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export type LocalTime = { date: string; hour: number; minute: number; second: number };

export class ServiceCalendar {
  readonly timezone: string;
  readonly dayCount: number;
  readonly #firstUtc: number;
  readonly #parts: Intl.DateTimeFormat;
  readonly #origins = new Map<number, number>();
  readonly #midnights = new Map<number, number>();

  constructor(timezone: string, firstDate: string, lastDate: string) {
    this.timezone = timezone;
    this.#firstUtc = Date.parse(`${firstDate}T00:00:00Z`);
    this.dayCount = Math.round((Date.parse(`${lastDate}T00:00:00Z`) - this.#firstUtc) / DAY) + 1;
    this.#parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  }

  /** Row of a date, or `null` outside the validity of the timetable. */
  dayIndex(date: string): number | null {
    const day = Math.round((Date.parse(`${date}T00:00:00Z`) - this.#firstUtc) / DAY);
    return day >= 0 && day < this.dayCount ? day : null;
  }

  date(day: number): string {
    return new Date(this.#firstUtc + day * DAY).toISOString().slice(0, 10);
  }

  /** The instant that service time 00:00 of a day refers to. */
  origin(day: number): number {
    return cached(this.#origins, day, () => this.#instant(day, 12 * HOUR) - 12 * HOUR);
  }

  /** The instant a local calendar day begins. The next day may begin 23 or 25 hours later. */
  midnight(day: number): number {
    return cached(this.#midnights, day, () => this.#instant(day, 0));
  }

  /** Local calendar day of an instant. May lie outside the validity. */
  dayAt(instant: number): number {
    return Math.floor((instant + this.#offset(instant) - this.#firstUtc) / DAY);
  }

  local(instant: number): LocalTime {
    const wall = new Date(instant + this.#offset(instant)).toISOString();
    return {
      date: wall.slice(0, 10),
      hour: Number(wall.slice(11, 13)),
      minute: Number(wall.slice(14, 16)),
      second: Number(wall.slice(17, 19)),
    };
  }

  /**
   * The instant a wall clock shows a time on a day. A time that is skipped in spring moves to the
   * hour after it; of the two in autumn, the first one counts.
   */
  at(day: number, hour: number, minute: number): number {
    return this.#instant(day, hour * HOUR + minute * 60_000);
  }

  /**
   * A moment as text for links: `2027-01-13T07:42` in local time. In the hour that comes twice in
   * autumn, the second one is written in UTC with a `Z`, because local time could not tell them apart.
   */
  format(instant: number): string {
    const minute = Math.floor(instant / 60_000) * 60_000;
    const wall = new Date(minute + this.#offset(minute)).toISOString().slice(0, 16);
    return this.parse(wall) === minute ? wall : `${new Date(minute).toISOString().slice(0, 16)}Z`;
  }

  /** The instant `format` was given, or `null` for other text and for times outside the validity. */
  parse(text: string): number | null {
    const match = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(Z?)$/.exec(text);
    if (!match) return null;
    const day = this.dayIndex(match[1]!);
    const instant = match[4]
      ? Date.parse(text)
      : day === null
        ? NaN
        : this.at(day, Number(match[2]), Number(match[3]));
    return instant >= this.start && instant < this.end ? instant : null;
  }

  /** First and last instant that can be shown. */
  get start(): number {
    return this.midnight(0);
  }

  get end(): number {
    return this.midnight(this.dayCount);
  }

  #instant(day: number, sinceMidnight: number): number {
    const wall = this.#firstUtc + day * DAY + sinceMidnight;
    // At most one clock change is near, so the offset of the day before or the one after it applies.
    const before = this.#offset(wall - DAY);
    const early = wall - before;
    const after = this.#offset(early);
    if (after === before) return early;
    const late = wall - after;
    // Neither fits a time that is skipped. `early` is then the same number of minutes past the gap.
    return this.#offset(late) === after ? late : early;
  }

  #offset(instant: number): number {
    const part = Object.fromEntries(
      this.#parts.formatToParts(instant).map(({ type, value }) => [type, value]),
    ) as Record<string, string>;
    const wall = Date.parse(
      `${part.year}-${part.month}-${part.day}T${part.hour}:${part.minute}:${part.second}Z`,
    );
    return wall - Math.floor(instant / 1000) * 1000;
  }
}

function cached(store: Map<number, number>, key: number, compute: () => number): number {
  let value = store.get(key);
  if (value === undefined) {
    value = compute();
    store.set(key, value);
  }
  return value;
}
