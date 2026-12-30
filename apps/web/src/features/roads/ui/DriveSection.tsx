import type { Playback } from "../../mobility/playback";
import { useView } from "../../mobility/ui/useView";
import type { Person } from "../../population/engine/person";
import { MINUTE_MS, type Roads } from "../model";
import { ABSENT } from "./CarDetails";
import { clockText, durationText, kilometres, RUN_LABEL } from "./labels";
import { useRoads } from "./useRoads";

type Props = {
  roads: Roads;
  playback: Playback;
  person: Person;
  onShowCar: () => void;
};

/** Which trips of a fictional resident are driven. */
export function DriveSection({ roads, playback, person, onShowCar }: Props) {
  const status = useRoads(roads, (view) => view.status);
  const run = useRoads(roads, (view) => view.run);
  useRoads(roads, (view) => view.drives);
  const instant = useView(playback, (view) => Math.floor(view.instant / 1000) * 1000);
  const drives = roads.drivesOf(person);
  return (
    <div className="plan drives">
      <h3>By car</h3>
      {status === "absent" ? (
        <p>{ABSENT}</p>
      ) : status === "failed" ? (
        <p role="alert">
          The drives could not be loaded.{" "}
          <button
            type="button"
            className="link-button"
            onClick={() => {
              roads.retry();
            }}
          >
            Load again
          </button>
        </p>
      ) : drives === null ? (
        <p role="status">Loading drives…</p>
      ) : drives.length === 0 ? (
        <p>Does not drive a car on the modelled day.</p>
      ) : (
        <>
          <ul className="drive-list">
            {drives.map(({ trip, departure, arrival }) => {
              const drive = roads.drive(person.person, trip);
              const clock = roads.clock(instant);
              const now =
                drive && clock !== null && clock >= drive.start && clock < drive[run].arrival;
              return (
                <li key={trip} aria-current={now ? "step" : undefined}>
                  {clockText(departure * MINUTE_MS)} to {clockText(arrival * MINUTE_MS)}
                  {drive && (
                    <span className="fact-note">
                      {kilometres(drive.metres.at(-1) ?? 0)} in{" "}
                      {durationText(drive[run].arrival - drive.start)},{" "}
                      {RUN_LABEL[run].toLowerCase()}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          <button type="button" className="text-button" onClick={onShowCar}>
            Show the simulated car
          </button>
        </>
      )}
    </div>
  );
}
