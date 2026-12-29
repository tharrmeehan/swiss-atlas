import { useMemo, useState } from "react";
import { TRANSIT_MODES, type TransitMode } from "../../../domain/contracts";
import { formatDate } from "../../../domain/format";
import type { BoardKind, BoardRow } from "../engine/board";
import type { Encoding } from "../encoding";
import type { Playback, TripRef } from "../playback";
import { clockTime, MODE_NAME, routeLabel } from "./labels";
import { LineBadge } from "./LineBadge";
import { TimetableStatus } from "./TimetableStatus";
import { useView } from "./useView";

const HOUR = 3_600_000;
const WINDOW = 2 * HOUR;
const PAGE = 10;

type Props = {
  playback: Playback;
  /** National stop number. */
  number: number;
  encoding: Encoding;
  onSelect: (trip: TripRef) => void;
};

/** Scheduled departures and arrivals from the simulated time on. */
export function StationBoard({ playback, number, encoding, onSelect }: Props) {
  const calendar = useView(playback, (view) => view.calendar);
  const modes = useView(playback, (view) => view.modes);
  const latestMinute = useView(playback, (view) => view.manifest?.latestMinute ?? 0);
  const minute = useView(playback, (view) => Math.floor(view.instant / 60_000));
  const [kind, setKind] = useState<BoardKind>("departures");
  const [only, setOnly] = useState<TransitMode | null>(null);
  const [limit, setLimit] = useState(PAGE);

  const serving = useMemo(
    // `modes` changes when another timetable has arrived.
    () =>
      TRANSIT_MODES.filter(
        (mode) => modes[mode] === "ready" && playback.stopIndex(mode)?.serves(number),
      ),
    [playback, modes, number],
  );
  const chosen = only !== null && serving.includes(only) ? only : null;
  const { rows, later } = useMemo(() => {
    const collect = (horizon: number) =>
      calendar === null
        ? []
        : (chosen ? [chosen] : serving)
            .flatMap(
              (mode) =>
                playback.stopIndex(mode)?.next(number, kind, calendar, minute * 60_000, horizon) ??
                [],
            )
            .sort((a, b) => a.time - b.time);
    const soon = collect(WINDOW);
    return { rows: soon, later: soon.length === 0 ? collect(24 * HOUR)[0] : undefined };
  }, [playback, calendar, serving, chosen, number, kind, minute]);

  // Beyond its first and last day the timetable is silent, which is not the same as no service.
  const now = minute * 60_000;
  const endsSoon = calendar !== null && now + 24 * HOUR > calendar.end;
  const nightMissing =
    calendar !== null && now < calendar.origin(0) + (latestMinute - 24 * 60) * 60_000;
  const settled = TRANSIT_MODES.every(
    (mode) => modes[mode] === "ready" || modes[mode] === "absent",
  );

  return (
    <div className="board">
      <h3>Scheduled {kind}</h3>
      {serving.length > 0 && calendar && (
        <>
          <div className="board-filters">
            <Choice
              label="Direction"
              options={[
                ["departures", "Departures"],
                ["arrivals", "Arrivals"],
              ]}
              value={kind}
              onChange={setKind}
            />
            {serving.length > 1 && (
              <Choice
                label="Mode"
                options={[
                  [null, "All"],
                  ...serving.map((mode) => [mode, MODE_NAME[mode].many] as [TransitMode, string]),
                ]}
                value={chosen}
                onChange={setOnly}
              />
            )}
          </div>
          <ul>
            {rows.slice(0, limit).map((row) => (
              <li key={`${row.mode}/${row.trip}/${row.day}/${row.time}`}>
                <button
                  type="button"
                  onClick={() => {
                    onSelect(row);
                  }}
                >
                  <time>{clockTime(calendar, row.time)}</time>
                  <span className="board-line" data-mode={row.mode}>
                    <LineBadge paint={encoding.paint(row.route, row.mode)}>
                      {routeLabel(row.route, row.mode)}
                    </LineBadge>
                  </span>
                  <span className="board-place">
                    {kind === "arrivals" && "from "}
                    {row.place}
                    {row.route.onRequest && <span className="fact-note">Only on request</span>}
                  </span>
                  <span className="board-platform">
                    {row.platform && <span className="visually-hidden">Platform </span>}
                    {row.platform}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {rows.length > limit && (
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setLimit(limit + PAGE);
              }}
            >
              Show more within 2 hours
            </button>
          )}
          {rows.length === 0 && (
            <p>
              No scheduled {kind} in the next 2 hours.
              {later && <> The next one is {whenLater(calendar, later, minute * 60_000)}.</>}
              {!later &&
                (endsSoon
                  ? " The timetable ends before the next one."
                  : " None in the next 24 hours.")}
            </p>
          )}
          {nightMissing && (
            <p className="fact-note">
              The timetable begins today. Night services of the day before are not part of it.
            </p>
          )}
        </>
      )}
      <TimetableStatus playback={playback} modes={TRANSIT_MODES} />
      {serving.length === 0 && settled && (
        <p>
          The timetable has no entry under the number of this stop. Its services may be listed at a
          neighbouring stop, such as the main station.
        </p>
      )}
      {rows.length > 0 && (
        <p className="fact-note">Planned times from the simulated time on, without delays.</p>
      )}
    </div>
  );
}

function whenLater(
  calendar: NonNullable<ReturnType<Playback["view"]>["calendar"]>,
  row: BoardRow,
  now: number,
): string {
  const time = clockTime(calendar, row.time);
  const date = calendar.local(row.time).date;
  return date === calendar.local(now).date ? `at ${time}` : `at ${time} on ${formatDate(date)}`;
}

function Choice<T extends string | null>(props: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="choice" role="group" aria-label={props.label}>
      {props.options.map(([value, text]) => (
        <button
          key={text}
          type="button"
          aria-pressed={value === props.value}
          onClick={() => {
            props.onChange(value);
          }}
        >
          {text}
        </button>
      ))}
    </div>
  );
}
