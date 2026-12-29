import {
  colorRegistrySchema,
  type ColorRegistry,
  type TransitLine,
} from "../../../domain/contracts";
import { load } from "../../../domain/load";

/** The published colours of lines, found by route of the timetable. */
export class LineColors {
  readonly registry: ColorRegistry;
  readonly #byRoute = new Map<string, TransitLine>();

  constructor(registry: ColorRegistry) {
    this.registry = registry;
    for (const line of registry.lines) {
      for (const route of line.routes) this.#byRoute.set(route, line);
    }
  }

  line(route: string): TransitLine | undefined {
    return this.#byRoute.get(route);
  }
}

/**
 * Requested at once, but used only when the map is complete. Vehicles wait for the map too, and work
 * that comes in between makes it place all its labels a second time.
 */
export async function loadLineColors(signal: AbortSignal, map: Promise<void>): Promise<LineColors> {
  return new LineColors(await load("colors.json", colorRegistrySchema, signal, map));
}
