/** Which dates the model covers, and which minute of its day a moment is. */
import type { ServiceCalendar } from "../../mobility/engine/time";

export type ModelDay =
  { modelled: true; minute: number } | { modelled: false; reason: "weekend" | "holiday" };

/**
 * The model has one weekday. It follows the wall clock: at 07:42 it shows minute 462. The clocks only
 * change on Sundays, which the model does not cover, so no minute is missing or comes twice.
 */
export function modelDay(
  calendar: ServiceCalendar,
  instant: number,
  excluded: ReadonlySet<string>,
): ModelDay {
  const { date, hour, minute } = calendar.local(instant);
  if (isWeekend(date)) return { modelled: false, reason: "weekend" };
  if (excluded.has(date)) return { modelled: false, reason: "holiday" };
  return { modelled: true, minute: hour * 60 + minute };
}

/** The first covered day from a date on, or before it at the end of the timetable. */
export function nearestModelDay(
  calendar: ServiceCalendar,
  day: number,
  excluded: ReadonlySet<string>,
): number | null {
  const covered = (index: number) => {
    const date = calendar.date(index);
    return !isWeekend(date) && !excluded.has(date);
  };
  for (let next = Math.max(day, 0); next < calendar.dayCount; next++)
    if (covered(next)) return next;
  for (let last = Math.min(day, calendar.dayCount - 1); last >= 0; last--) {
    if (covered(last)) return last;
  }
  return null;
}

function isWeekend(date: string): boolean {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
}
