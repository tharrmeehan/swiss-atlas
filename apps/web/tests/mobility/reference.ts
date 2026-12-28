/**
 * A deliberately simple evaluator: every trip, every day, no index, straight from the description of
 * the feed. It shares no code with the engine except the conversion to Web Mercator.
 */
import { mercator, ORIGIN } from "../../src/features/mobility/data/timetable";
import type { ServiceCalendar } from "../../src/features/mobility/engine/time";
import { DEGREE, type Feed, type FeedTrip } from "./feed";

export type Expected = {
  trip: number;
  day: number;
  state: "moving" | "standing";
  position: { x: number; y: number } | null;
};

/** Seconds of [arrival, departure] per stop: events of one minute share it evenly. */
export function spread(times: FeedTrip["times"]): [number, number][] {
  const events = times.flatMap(([arrival, departure], stop) =>
    departure > arrival
      ? [
          { stop, minute: arrival, kind: "arrival" },
          { stop, minute: departure, kind: "departure" },
        ]
      : [{ stop, minute: arrival, kind: "both" }],
  );
  const seconds = events.map((event) => {
    const same = events.filter((other) => other.minute === event.minute);
    return event.minute * 60 + Math.floor((60 * same.indexOf(event)) / same.length);
  });
  return times.map((_, stop) => {
    const mine = seconds.filter((_, row) => events[row]!.stop === stop);
    return [mine[0]!, mine.at(-1)!];
  });
}

export function expected(feed: Feed, calendar: ServiceCalendar, instant: number): Expected[] {
  const trips = [...feed.trips].sort((a, b) => a.pattern - b.pattern || a.start - b.start);
  const result: Expected[] = [];
  trips.forEach((trip, row) => {
    if (trip.onRequest) return;
    const seconds = spread(trip.times);
    for (const day of trip.days) {
      const elapsed = (instant - calendar.origin(day)) / 1000 - trip.start * 60;
      if (elapsed < 0 || elapsed >= seconds.at(-1)![0]) continue;
      const { legs } = feed.patterns[trip.pattern]!;
      const stop = seconds.findLastIndex(([arrival]) => arrival <= elapsed);
      const [, departure] = seconds[stop]!;
      if (elapsed < departure) {
        const ahead = legs[stop];
        const behind = legs[stop - 1];
        const at = ahead?.points[0] ?? behind?.points.at(-1);
        result.push({ trip: row, day, state: "standing", position: at ? project(at) : null });
      } else {
        const leg = legs[stop];
        const share = (elapsed - departure) / (seconds[stop + 1]![0] - departure);
        const position = leg ? walk(leg.points.map(project), share) : null;
        result.push({ trip: row, day, state: "moving", position });
      }
    }
  });
  return result;
}

function project([lon, lat]: [number, number]) {
  const { x, y } = mercator(Math.round(lon * DEGREE) / DEGREE, Math.round(lat * DEGREE) / DEGREE);
  return { x: x - ORIGIN.x, y: y - ORIGIN.y };
}

function walk(points: { x: number; y: number }[], share: number) {
  const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i]!.x, p.y - points[i]!.y));
  let left = share * lengths.reduce((sum, length) => sum + length, 0);
  for (const [index, length] of lengths.entries()) {
    const [from, to] = [points[index]!, points[index + 1]!];
    if (left <= length || index === lengths.length - 1) {
      const part = length > 0 ? Math.min(1, left / length) : 0;
      return { x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part };
    }
    left -= length;
  }
  return points[0]!;
}
