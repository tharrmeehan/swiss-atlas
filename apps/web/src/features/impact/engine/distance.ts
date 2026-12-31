/** Lengths of checked paths, measured in the Swiss national grid LV95. */
import type { Timetable } from "../../mobility/data/timetable";
import { degrees } from "../../mobility/rendering/route";

/** swisstopo's approximate formulas, good to about a metre inside Switzerland. */
export function lv95(lon: number, lat: number): [east: number, north: number] {
  const x = (lat * 3600 - 169_028.66) / 10_000;
  const y = (lon * 3600 - 26_782.5) / 10_000;
  return [
    2_600_072.37 + 211_455.93 * y - 10_938.51 * y * x - 0.36 * y * x ** 2 - 44.54 * y ** 3,
    1_200_147.07 +
      308_807.95 * x +
      3_745.25 * y ** 2 +
      76.63 * x ** 2 -
      194.56 * y ** 2 * x +
      119.79 * x ** 3,
  ];
}

/** Metres from one stop of a trip to the next, or `undefined` where no path was found. */
export function pathLengths(
  timetable: Timetable,
): (trip: number, position: number) => number | undefined {
  const { trips, journeys, patterns, legs } = timetable;
  const known = new Map<number, number>();
  return (trip, position) => {
    const leg = patterns.leg[patterns.first[journeys.pattern[trips.journey[trip]!]!]! + position]!;
    if (leg < 0) return undefined;
    let metres = known.get(leg);
    if (metres === undefined) {
      metres = 0;
      let last: [number, number] | undefined;
      for (let point = legs.first[leg]!; point < legs.first[leg + 1]!; point++) {
        const next = lv95(...degrees(legs.x[point]!, legs.y[point]!));
        if (last) metres += Math.hypot(next[0] - last[0], next[1] - last[1]);
        last = next;
      }
      known.set(leg, metres);
    }
    return metres;
  };
}
