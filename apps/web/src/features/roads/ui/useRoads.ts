import { useSyncExternalStore } from "react";
import type { Roads, RoadsView } from "../model";

/** Part of the state of the cars. `select` has to return something stable, as with `useView`. */
export function useRoads<T>(roads: Roads, select: (view: RoadsView) => T): T {
  return useSyncExternalStore(roads.subscribe, () => select(roads.view()));
}
