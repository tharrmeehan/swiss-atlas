/** What the map can show about each commune, and how values become colour classes. */
import { ACTIVITIES } from "../../domain/contracts";
import type { PopulationRecords } from "./data/records";
import { HOME, WEIGHT_UNIT } from "./data/records";
import type { Presence } from "./engine/presence";

export const MEASURES = [
  "present",
  "change",
  "residents",
  "home",
  "work",
  "education",
  "out",
] as const;
export type Measure = (typeof MEASURES)[number];

export const isMeasure = (value: string): value is Measure =>
  (MEASURES as readonly string[]).includes(value);

/** Lower bounds of the classes. The first class has none. */
export const PRESENT_BREAKS = [50, 150, 500, 1500, 4000] as const;
export const ACTIVITY_BREAKS = [5, 25, 100, 500, 2000] as const;
/** Percent of the residents. The middle class means "about as many people as residents". */
export const CHANGE_BREAKS = [-50, -30, -10, 10, 30, 100] as const;

type Definition = {
  label: string;
  explanation: string;
  unit: string;
  scale: "sequential" | "diverging";
  breaks: readonly number[];
};

export const measureInfo: Record<Measure, Definition> = {
  present: {
    label: "People present",
    explanation: "Everyone who is in the commune at this minute, whatever they do",
    unit: "per km² of land",
    scale: "sequential",
    breaks: PRESENT_BREAKS,
  },
  change: {
    label: "Present compared with residents",
    explanation: "People present compared with residents",
    unit: "difference in percent",
    scale: "diverging",
    breaks: CHANGE_BREAKS,
  },
  residents: {
    label: "Residents",
    explanation: "Where the fictional residents live. Does not change with time",
    unit: "per km² of land",
    scale: "sequential",
    breaks: PRESENT_BREAKS,
  },
  home: {
    label: "At home",
    explanation: "Residents who are at home at this minute",
    unit: "per km² of land",
    scale: "sequential",
    breaks: PRESENT_BREAKS,
  },
  work: {
    label: "At work",
    explanation: "People at a workplace outside their home, counted where they work",
    unit: "per km² of land",
    scale: "sequential",
    breaks: ACTIVITY_BREAKS,
  },
  education: {
    label: "In education",
    explanation: "Pupils and students, counted at the place of education",
    unit: "per km² of land",
    scale: "sequential",
    breaks: ACTIVITY_BREAKS,
  },
  out: {
    label: "On errands or leisure",
    explanation: "Counted at the place of the errand or activity",
    unit: "per km² of land",
    scale: "sequential",
    breaks: ACTIVITY_BREAKS,
  },
};

const KINDS = ACTIVITIES.length;
const COUNTED: Record<Exclude<Measure, "residents" | "change">, readonly number[]> = {
  present: ACTIVITIES.map((_, index) => index),
  home: [HOME],
  work: [ACTIVITIES.indexOf("work")],
  education: [ACTIVITIES.indexOf("education")],
  out: [ACTIVITIES.indexOf("errand"), ACTIVITIES.indexOf("leisure")],
};

/** Fictional residents by commune, in thousandths. */
export function residentWeights(records: PopulationRecords): Float64Array {
  const result = new Float64Array(records.communes);
  const { person } = records;
  for (let row = 0; row < person.count; row++) result[person.home[row]!]! += person.weight[row]!;
  return result;
}

/**
 * Value of a measure per commune. `land` is the area in km² without lakes; a commune without a known
 * area has no density and yields NaN.
 */
export function measureValues(
  measure: Measure,
  presence: Presence,
  residents: Float64Array,
  land: Float64Array,
): Float64Array {
  const result = new Float64Array(residents.length);
  for (let zone = 0; zone < result.length; zone++) {
    if (measure === "residents") {
      result[zone] = residents[zone]! / WEIGHT_UNIT / land[zone]!;
      continue;
    }
    let people = 0;
    for (const kind of COUNTED[measure === "change" ? "present" : measure]) {
      people += presence.there[zone * KINDS + kind]!;
    }
    result[zone] =
      measure === "change"
        ? (people / residents[zone]! - 1) * 100
        : people / WEIGHT_UNIT / land[zone]!;
  }
  return result;
}

/** Number of breaks at or below the value, or -1 where there is no value. */
export function classOf(value: number, breaks: readonly number[]): number {
  if (!Number.isFinite(value)) return -1;
  let found = 0;
  while (found < breaks.length && value >= breaks[found]!) found++;
  return found;
}
