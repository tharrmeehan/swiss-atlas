import type { TransitManifest } from "../../../domain/contracts";
import { formatCount, formatDate } from "../../../domain/format";
import type { Playback } from "../playback";
import { MODE_NAME } from "./labels";
import { useView } from "./useView";

/** How much of the timetable the map can show, for the simulated service day. */
export function Coverage({ playback }: { playback: Playback }) {
  const manifest = useView(playback, (view) => view.manifest);
  const calendar = useView(playback, (view) => view.calendar);
  const day = useView(playback, (view) => view.calendar?.dayAt(view.instant) ?? 0);
  if (!manifest || !calendar) return null;
  return (
    <section className="coverage" aria-labelledby="coverage-title">
      <h3 id="coverage-title">Timetable coverage</h3>
      <p>
        Edition {manifest.feedVersion} of the official timetable, valid from{" "}
        {formatDate(manifest.firstDate)} to {formatDate(manifest.lastDate)}. Times are local time in
        Switzerland. The table counts scheduled trips on the service day{" "}
        <strong>{formatDate(calendar.date(day))}</strong>. A trip is one journey in the timetable,
        not one physical vehicle.
      </p>
      <Table manifest={manifest} day={day} />
      <ul>
        <li>
          <strong>Drawn:</strong> the whole way is known. <strong>Partly:</strong> the vehicle is
          hidden on some sections, mostly abroad. <strong>Not drawn:</strong> no plausible way was
          found, the times still appear at stations. <strong>On request:</strong> runs only when
          booked.
        </li>
        <li>
          Left out, because the timetable gives only an interval and no departure times:{" "}
          {manifest.modes
            .filter((mode) => mode.headwayTripsExcluded > 0)
            .map(
              (mode) =>
                `${formatCount(mode.headwayTripsExcluded)} entries for ${MODE_NAME[mode.mode].many.toLowerCase()}`,
            )
            .join(", ")}
          .
        </li>
        {manifest.modes.map((mode) => (
          <li key={mode.mode}>
            <strong>{MODE_NAME[mode.mode].many}:</strong> {mode.pathMethod} Found for{" "}
            {formatCount(mode.stopPairsWithPath)} of {formatCount(mode.stopPairs)} pairs of
            neighbouring stops in Switzerland.
          </li>
        ))}
      </ul>
    </section>
  );
}

function Table({ manifest, day }: { manifest: TransitManifest; day: number }) {
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th scope="col">Mode</th>
            <th scope="col">Scheduled</th>
            <th scope="col">Drawn</th>
            <th scope="col">Partly</th>
            <th scope="col">Not drawn</th>
            <th scope="col">On request</th>
          </tr>
        </thead>
        <tbody>
          {manifest.modes.map(({ mode, daily }) => {
            const groups = [daily.complete, daily.partial, daily.unmapped, daily.onRequest].map(
              (counts) => counts[day] ?? 0,
            );
            return (
              <tr key={mode}>
                <th scope="row">{MODE_NAME[mode].many}</th>
                <td>{formatCount(groups.reduce((sum, count) => sum + count, 0))}</td>
                {groups.map((count, index) => (
                  <td key={index}>{formatCount(count)}</td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
