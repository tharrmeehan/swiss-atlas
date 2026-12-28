import type { TransitMode } from "../../../domain/contracts";
import type { Playback } from "../playback";
import { MODE_NAME } from "./labels";
import { useView } from "./useView";

type Props = { playback: Playback; modes: readonly TransitMode[] };

/** Which of the given timetables are still missing, with a way to ask for them again. */
export function TimetableStatus({ playback, modes }: Props) {
  const states = useView(playback, (view) => view.modes);
  const names = (state: string) =>
    modes
      .filter((mode) => states[mode] === state)
      .map((mode) => MODE_NAME[mode].many.toLowerCase())
      .join(", ");
  const loading = names("loading");
  const failed = names("failed");
  return (
    <>
      {loading !== "" && (
        <p role="status" className="fact-note">
          Loading timetable: {loading}
        </p>
      )}
      {failed !== "" && (
        <p className="fact-note">
          Timetable not available: {failed}.{" "}
          <button
            type="button"
            className="link-button"
            onClick={() => {
              playback.retry();
            }}
          >
            Load again
          </button>
        </p>
      )}
    </>
  );
}
