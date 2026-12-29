import { useSyncExternalStore } from "react";
import type { Population, PopulationView } from "../model";

/** Part of the population state. `select` has to return something stable, as with `useView`. */
export function usePopulation<T>(population: Population, select: (view: PopulationView) => T): T {
  return useSyncExternalStore(population.subscribe, () => select(population.view()));
}
