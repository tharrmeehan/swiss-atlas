import { useSyncExternalStore } from "react";
import type { Walks, WalksView } from "../model";

/** Part of the state of the walks. `select` has to return something stable, as with `useView`. */
export function useWalks<T>(walks: Walks, select: (view: WalksView) => T): T {
  return useSyncExternalStore(walks.subscribe, () => select(walks.view()));
}
