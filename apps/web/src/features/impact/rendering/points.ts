/**
 * Regional impact as points on the map: stations, never areas around them.
 *
 * `tone` chooses the colour, `label` says the same in text, so that colour is never alone.
 */
import type { FeatureCollection } from "geojson";
import { formatCount } from "../../../domain/format";
import type { CompareMode } from "../../scenarios/rendering/comparison";
import { BUDGETS, cellOf, changeOf, summarizeAccess, verdict, type Budget } from "../engine/access";
import type { PairedTrip, Place, ReachData } from "../engine/dataset";
import { summarizeFootprint, type Ledger } from "../engine/footprint";
import type { ImpactView } from "../engine/metrics";
import { NEVER } from "../engine/reach";
import { summarizeTravelers } from "../engine/travelers";
import { kilograms, minutes, signed } from "../ui/format";

/** Colour classes: six for levels, seven for changes around a neutral middle, one for unknown. */
export type Tone =
  `level-${0 | 1 | 2 | 3 | 4 | 5}` | `change-${0 | 1 | 2 | 3 | 4 | 5 | 6}` | "unknown";

/** Fixed over budgets, runs and scenarios, so that one colour always means the same number. */
export const SCALES: Record<ImpactView, { level: readonly number[]; change: readonly number[] }> = {
  reach: { level: [10, 30, 60, 120, 200], change: [1, 5, 20] },
  // Trips; seconds of later arrival.
  travelers: { level: [50, 100, 200, 300, 500], change: [60, 3600, 14_400] },
  // Grams.
  footprint: { level: [1000, 3000, 6000, 10_000, 15_000], change: [1, 25, 100] },
};

export function levelTone(view: ImpactView, value: number): Tone {
  const step = SCALES[view].level.filter((limit) => value >= limit).length;
  return `level-${step as 0}`;
}

/** `worse` is positive where more is bad (delay, grams) and negative where more is good (reach). */
export function changeTone(view: ImpactView, value: number): Tone {
  const size = SCALES[view].change.filter((limit) => Math.abs(value) >= limit).length;
  const worse = view === "reach" ? value < 0 : value > 0;
  return `change-${(3 + (worse ? size : -size)) as 3}`;
}

type Point = {
  place: Place;
  tone: Tone;
  label: string;
  kind: "origin" | "destination";
  /** The label is a sign on the point itself. */
  mark?: boolean;
};

export type PointInput = {
  readonly view: ImpactView;
  readonly mode: CompareMode;
  readonly origins: readonly Place[];
  readonly reach: ReachData | null;
  readonly budget: Budget;
  readonly trips: readonly PairedTrip[];
  readonly ledger: Ledger | null;
  readonly originId: string | null;
  readonly destinationId: string | null;
};

export function impactPoints(input: PointInput): FeatureCollection {
  const all = input.origins.map((place): Point => ({
    place,
    kind: "origin",
    ...valueAt(input, place),
  }));
  const chosen = input.origins.findIndex(({ id }) => id === input.originId);
  // Nobody sampled starts at some stations. That is neither zero nor unknown, so they stay out.
  const points =
    input.view === "reach"
      ? all
      : all.filter(({ place }) => input.trips.some(({ originId }) => originId === place.id));
  const own = all[chosen];
  // One origin at a time: its destinations replace the other origins.
  const shown =
    input.view === "reach" && input.reach && own ? [...destinations(input, chosen), own] : points;
  return {
    type: "FeatureCollection",
    features: shown.flatMap(({ place, tone, label, kind, mark = false }) =>
      place.center
        ? [
            {
              type: "Feature" as const,
              properties: {
                id: place.id,
                name: place.name,
                tone,
                label,
                kind,
                mark,
                selected: place.id === (input.destinationId ?? input.originId),
              },
              geometry: { type: "Point" as const, coordinates: [...place.center] },
            },
          ]
        : [],
    ),
  };
}

const UNKNOWN = { tone: "unknown", label: "?" } as const;

function valueAt(input: PointInput, place: Place): Pick<Point, "tone" | "label"> {
  const { view, mode, reach, budget, ledger } = input;
  const show = (
    before: number | undefined,
    after: number | undefined,
    change: number | undefined,
    text: (value: number) => string,
  ): Pick<Point, "tone" | "label"> => {
    const value = mode === "baseline" ? before : mode === "scenario" ? after : change;
    if (value === undefined) return UNKNOWN;
    return mode === "difference"
      ? { tone: changeTone(view, value), label: signed(value, text) }
      : { tone: levelTone(view, value), label: text(value) };
  };
  const mine = (trip: PairedTrip) => trip.originId === place.id;
  if (view === "reach") {
    const row = reach?.origins.findIndex(({ id }) => id === place.id) ?? -1;
    if (!reach || row < 0) return UNKNOWN;
    const { before, after, change } = summarizeAccess(reach, row, budget);
    return show(before, after, change, formatCount);
  }
  if (view === "travelers") {
    const { before, after, lost, removed, delay } = summarizeTravelers(input.trips.filter(mine));
    if (mode !== "difference") return show(before, after, undefined, formatCount);
    if (!delay && lost === 0 && removed > 0) return { tone: "change-3", label: `${removed} out` };
    if (lost > 0) return { tone: "change-6", label: `${lost} lost` };
    return show(undefined, undefined, delay?.positive, (seconds) => `${minutes(seconds)} min`);
  }
  const { total } = summarizeFootprint(ledger?.trips.filter(({ trip }) => mine(trip)) ?? []);
  return show(total?.before, total?.after, total?.change, (grams) => `${kilograms(grams)} kg`);
}

const MARK = { lost: "−", gained: "+", unknown: "?", retained: "" } as const;
const TONE = {
  lost: "change-6",
  gained: "change-0",
  unknown: "unknown",
  retained: "change-3",
} as const;

/** Stations out of reach in both runs are left out. There would be hundreds that say nothing. */
function destinations({ mode, reach, budget }: PointInput, origin: number): Point[] {
  if (!reach) return [];
  return reach.destinations.flatMap((place, column): Point[] => {
    if (place.id === reach.origins[origin]!.id) return [];
    const cell = cellOf(reach, origin, column);
    if (mode === "difference") {
      const change = changeOf(reach, cell, budget);
      if (change === "outside") return [];
      return [{ place, kind: "destination", tone: TONE[change], label: MARK[change], mark: true }];
    }
    const table = mode === "baseline" ? reach.before : reach.after;
    const state = verdict(table, cell, budget);
    if (state === "out") return [];
    const seconds = table.seconds[cell]!;
    if (state === "unknown" || seconds === NEVER)
      return [{ place, kind: "destination", mark: true, ...UNKNOWN }];
    // Near is dark, far is light.
    const band = BUDGETS.findIndex((limit) => seconds <= limit * 60);
    const tone: Tone = `level-${(5 - band) as 5}`;
    return [{ place, kind: "destination", tone, label: String(Math.ceil(seconds / 60)) }];
  });
}
