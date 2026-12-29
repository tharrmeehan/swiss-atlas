/**
 * What the colour of a service means. The only place that turns a route into colours, for the map,
 * the inspector, the station board and the legend alike.
 *
 * Published colours stay as they are. Only the text on them may change, when it would be hard to
 * read, and `Paint.published` still holds the original.
 */
import type { LineColor, TransitLine, TransitMode } from "../../domain/contracts";
import { palettes, type Palette, type Theme } from "../map/palette";
import { serviceGroup } from "./categories";
import type { LineColors } from "./data/colors";
import type { Route, Timetable } from "./data/timetable";

export const COLOR_MODES = ["line", "mode", "category", "operator", "state"] as const;
export type ColorMode = (typeof COLOR_MODES)[number];
export const DEFAULT_COLOR_MODE: ColorMode = "line";

export const isColorMode = (value: string): value is ColorMode =>
  (COLOR_MODES as readonly string[]).includes(value);

/** Modes that need the published file. */
export const NEEDS_REGISTRY: ReadonlySet<ColorMode> = new Set<ColorMode>(["line", "operator"]);

export type Paint = {
  fill: string;
  /** Readable on `fill`. */
  text: string;
  border: string | null;
  published: LineColor | null;
  /** The line has no published colour, so its sign is an outline. */
  missing: boolean;
};

type RouteInfo = Pick<Route, "id" | "category">;

/** WCAG asks for this much between small text and what is behind it. */
const TEXT_CONTRAST = 4.5;

export class Encoding {
  readonly by: ColorMode;
  readonly theme: Theme;
  readonly lines: LineColors | null;
  /** Operators with a colour of their own, by number of lines. */
  readonly operators: readonly string[];
  readonly #colors: Palette;
  readonly #paints = new Map<string, Paint>();
  readonly #fills = new WeakMap<Timetable, Float32Array>();

  constructor(wanted: ColorMode, lines: LineColors | null, theme: Theme) {
    // Until the published colours are there, and if they never come, colours mean the mode.
    this.by = lines === null && NEEDS_REGISTRY.has(wanted) ? "mode" : wanted;
    this.lines = lines;
    this.theme = theme;
    this.#colors = palettes[theme];
    this.operators = lines && wanted === "operator" ? largest(lines, this.#colors) : [];
  }

  paint(route: RouteInfo, mode: TransitMode): Paint {
    const key = `${mode}/${route.id}`;
    let paint = this.#paints.get(key);
    if (!paint) {
      paint = this.#paint(route, mode);
      this.#paints.set(key, paint);
    }
    return paint;
  }

  /** All routes of a line look the same. */
  paintLine({ routes, category, mode }: TransitLine): Paint {
    return this.paint({ id: routes[0] ?? "", category }, mode);
  }

  /** Colour of a selected way. Its vehicle changes state on the way, so states give none. */
  way(route: RouteInfo, mode: TransitMode): string | null {
    return this.by === "state" ? null : this.paint(route, mode).fill;
  }

  /** Two packed colours per route, moving and standing, so that a frame only copies numbers. */
  fills(timetable: Timetable): Float32Array {
    let fills = this.#fills.get(timetable);
    if (!fills) {
      const { routes, mode } = timetable;
      fills = new Float32Array(routes.length * 2);
      const state = [packed(this.#colors.moving), packed(this.#colors.standing)] as const;
      for (const [row, route] of routes.entries()) {
        const fill = packed(this.paint(route, mode).fill);
        fills[row * 2] = this.by === "state" ? state[0] : fill;
        fills[row * 2 + 1] = this.by === "state" ? state[1] : fill;
      }
      this.#fills.set(timetable, fills);
    }
    return fills;
  }

  operatorColor(agency: string | undefined): string {
    const place = agency === undefined ? -1 : this.operators.indexOf(agency);
    return this.#colors.operators[place] ?? this.#colors.otherOperator;
  }

  #paint(route: RouteInfo, mode: TransitMode): Paint {
    const line = this.lines?.line(route.id);
    const plain = (fill: string, missing = false): Paint => ({
      fill,
      text: readable(undefined, fill),
      border: null,
      published: line?.color ?? null,
      missing,
    });
    switch (this.by) {
      case "line": {
        const color = line?.color;
        if (!color) return plain(this.#colors.unpublished[mode], true);
        return {
          fill: color.background,
          text: readable(color.text, color.background),
          border: color.border ?? null,
          published: color,
          missing: false,
        };
      }
      case "mode":
        return plain(this.#colors.vehicles[mode]);
      case "category":
        return plain(this.#colors.categories[serviceGroup(route.category)]);
      case "operator":
        return plain(this.operatorColor(line?.agency));
      case "state":
        return plain(this.#colors.textSoft);
    }
  }
}

function largest(lines: LineColors, colors: Palette): string[] {
  const count = new Map<string, number>();
  for (const { agency } of lines.registry.lines) count.set(agency, (count.get(agency) ?? 0) + 1);
  return [...count]
    .sort(([a, m], [b, n]) => n - m || (a < b ? -1 : 1))
    .slice(0, colors.operators.length)
    .map(([agency]) => agency);
}

// --- colours --------------------------------------------------------------------------------------

/** `#rrggbb` as one number. 24 bits fit a 32-bit float exactly. */
export function packed(hex: string): number {
  return Number.parseInt(hex.slice(1), 16);
}

export function luminance(hex: string): number {
  const value = packed(hex);
  const [r, g, b] = [value >> 16, (value >> 8) & 255, value & 255].map((channel) => {
    const share = channel / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

/** The published colour of the text, or black or white where it is missing or hard to read. */
export function readable(text: string | undefined, fill: string): string {
  if (text !== undefined && contrast(text, fill) >= TEXT_CONTRAST) return text;
  return contrast("#000000", fill) >= contrast("#ffffff", fill) ? "#000000" : "#ffffff";
}
