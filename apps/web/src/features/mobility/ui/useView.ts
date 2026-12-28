import { useSyncExternalStore } from "react";
import type { Playback, PlaybackView } from "../playback";

/**
 * Part of the playback state. The component renders again only when the selected part changes, so
 * `select` has to return something stable, such as a value stored in the view.
 */
export function useView<T>(playback: Playback, select: (view: PlaybackView) => T): T {
  return useSyncExternalStore(playback.subscribe, () => select(playback.view()));
}
