import { useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { formatCount, formatDate } from "../../../domain/format";
import { TRANSIT_MODES, type TransitMode } from "../../../domain/contracts";
import { activity, ACTIVITY_MINUTES } from "../engine/board";
import { SPEEDS } from "../engine/clock";
import type { Playback, PlaybackView } from "../playback";
import { clockTime } from "./labels";
import { useView } from "./useView";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const STEPS: Partial<Record<string, number>> = {
  ArrowLeft: -MINUTE,
  ArrowDown: -MINUTE,
  ArrowRight: MINUTE,
  ArrowUp: MINUTE,
  PageDown: -HOUR,
  PageUp: HOUR,
};

type Props = {
  playback: Playback;
  /** Modes switched on in the layer panel. The activity curve follows them. */
  shown: ReadonlySet<TransitMode>;
  /** What another view shows at this time. Replaces the curve and the label of the timetable. */
  other?: { label: ReactNode; curve: ReactNode } | undefined;
};

export function PlaybackBar({ playback, shown, other }: Props) {
  const view = useView(playback, (current) => current);
  const { calendar, manifest } = view;
  if (!calendar || !manifest) {
    return (
      <section className="playback" aria-label="Timetable playback">
        {view.error ? (
          <p role="alert">
            The timetable could not be loaded.{" "}
            <button
              type="button"
              className="text-button"
              onClick={() => {
                playback.retry();
              }}
            >
              Load timetable again
            </button>
          </p>
        ) : (
          <p role="status">Loading timetable…</p>
        )}
      </section>
    );
  }
  return <Controls {...{ playback, shown, other, view, calendar, manifest }} />;
}

type ControlsProps = Props & {
  view: PlaybackView;
  calendar: NonNullable<PlaybackView["calendar"]>;
  manifest: NonNullable<PlaybackView["manifest"]>;
};

function Controls({ playback, shown, other, view, calendar, manifest }: ControlsProps) {
  const [refused, setRefused] = useState(false);
  const { instant, playing, speed } = view;
  const day = calendar.dayAt(instant);
  const midnight = calendar.midnight(day);
  const length = calendar.midnight(day + 1) - midnight;
  const atEnd = instant >= calendar.end - 1;

  const onKey = (event: KeyboardEvent) => {
    const step = STEPS[event.key];
    if (step === undefined) return;
    event.preventDefault();
    playback.step(step);
  };

  return (
    <section className="playback" aria-label="Timetable playback">
      <div className="playback-row">
        <button
          type="button"
          className="play"
          disabled={atEnd}
          onClick={() => {
            if (playing) playback.pause();
            else playback.play();
          }}
        >
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path d={playing ? "M5 3h3.5v14H5zM11.5 3H15v14h-3.5z" : "M5 2.5 17 10 5 17.5z"} />
          </svg>
          <span className="visually-hidden">{playing ? "Pause" : "Play"}</span>
        </button>
        <p className="playback-time" data-testid="playback-time">
          {clockTime(calendar, instant, true)}
        </p>
        <DateField
          date={calendar.date(day)}
          first={manifest.firstDate}
          last={manifest.lastDate}
          onChoose={(date) => {
            const chosen = calendar.dayIndex(date);
            if (chosen === null) return false;
            const { hour, minute } = calendar.local(instant);
            playback.seek(calendar.at(chosen, hour, minute));
            return true;
          }}
          onRefused={setRefused}
        />
        <span className="playback-buttons">
          <StepButton
            label="Back 1 minute"
            path="M12.5 4.5 7 10l5.5 5.5"
            onStep={() => {
              playback.step(-MINUTE);
            }}
          />
          <StepButton
            label="Forward 1 minute"
            path="M7.5 4.5 13 10l-5.5 5.5"
            onStep={() => {
              playback.step(MINUTE);
            }}
          />
        </span>
        <label className="playback-speed">
          <span className="visually-hidden">Speed</span>
          <select
            value={speed}
            onChange={(event) => {
              playback.setSpeed(Number(event.target.value));
            }}
          >
            {SPEEDS.map((option) => (
              <option key={option} value={option}>
                {option}×
              </option>
            ))}
          </select>
        </label>
        {/* A model of a typical day has no "now". */}
        <button
          type="button"
          className="text-button"
          hidden={other !== undefined && shown.size === 0}
          disabled={!view.coversToday}
          title="The timetable at the current clock time. This is not live data."
          onClick={() => {
            playback.seek(Date.now());
            playback.setSpeed(1);
          }}
        >
          Scheduled now
        </button>
        <button
          type="button"
          className="text-button"
          onClick={() => {
            playback.reset();
          }}
        >
          Reset
        </button>
        <p className="playback-label">
          {other?.label}
          {(!other || shown.size > 0) && (
            <span>
              <strong>Scheduled playback</strong> · estimated positions
            </span>
          )}
        </p>
      </div>
      <div className="timeline">
        {other ? (
          other.curve
        ) : (
          <ActivityCurve playback={playback} shown={shown} day={day} view={view} />
        )}
        <input
          type="range"
          aria-label="Time of day"
          aria-valuetext={`${clockTime(calendar, instant)}, ${formatDate(calendar.date(day))}`}
          min={0}
          max={length - 1}
          step={1000}
          value={instant - midnight}
          onKeyDown={onKey}
          onChange={(event) => {
            playback.seek(midnight + event.target.valueAsNumber);
          }}
        />
        <ol className="timeline-hours" aria-hidden="true">
          {[0, 6, 12, 18].map((hour) => (
            <li
              key={hour}
              style={{ left: `${((calendar.at(day, hour, 0) - midnight) / length) * 100}%` }}
            >
              {String(hour).padStart(2, "0")}:00
            </li>
          ))}
        </ol>
      </div>
      {refused && (
        <p className="playback-message" role="alert">
          The timetable covers {formatDate(manifest.firstDate)} to {formatDate(manifest.lastDate)}.
        </p>
      )}
      {atEnd && (
        <p className="playback-message" role="status">
          This is the end of the timetable. Choose an earlier time to continue.
        </p>
      )}
    </section>
  );
}

type DateFieldProps = {
  date: string;
  first: string;
  last: string;
  /** Returns `false` for a date outside the timetable. */
  onChoose: (date: string) => boolean;
  onRefused: (refused: boolean) => void;
};

/**
 * Typing a date passes through dates nobody means, such as the year 0002 or January of the wrong
 * year. They stay in the field until Enter or until it is left, and only then count as a mistake.
 */
function DateField({ date, first, last, onChoose, onRefused }: DateFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const finish = () => {
    onRefused(draft !== null);
    setDraft(null);
  };
  return (
    <input
      type="date"
      aria-label="Date"
      value={draft ?? date}
      min={first}
      max={last}
      onChange={(event) => {
        onRefused(false);
        setDraft(onChoose(event.target.value) ? null : event.target.value);
      }}
      onBlur={finish}
      onKeyDown={(event) => {
        if (event.key === "Enter") finish();
      }}
    />
  );
}

function StepButton(props: { label: string; path: string; onStep: () => void }) {
  return (
    <button type="button" className="icon-button" onClick={props.onStep}>
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d={props.path} className="stroke" />
      </svg>
      <span className="visually-hidden">{props.label}</span>
    </button>
  );
}

type CurveProps = {
  playback: Playback;
  shown: ReadonlySet<TransitMode>;
  day: number;
  view: PlaybackView;
};

/** Trips running through the day, counted from the timetable for the modes shown on the map. */
function ActivityCurve({ playback, shown, day, view }: CurveProps) {
  const { calendar, modes } = view;
  const ready = TRANSIT_MODES.filter((mode) => shown.has(mode) && modes[mode] === "ready").join();
  const minutes = useMemo(() => {
    const total = new Uint32Array(ACTIVITY_MINUTES);
    for (const mode of TRANSIT_MODES) {
      const timetable = ready.split(",").includes(mode) ? playback.timetable(mode) : undefined;
      if (!timetable || !calendar) continue;
      activity(timetable, calendar, day).forEach((count, minute) => {
        total[minute] = (total[minute] ?? 0) + count;
      });
    }
    return total;
  }, [playback, calendar, day, ready]);
  const highest = Math.max(...minutes);
  if (highest === 0) return null;
  // One point per ten minutes is finer than a pixel on most screens.
  const points = Array.from(minutes)
    .map((count, minute) => `${minute} ${100 - (count / highest) * 100}`)
    .filter((_, minute) => minute % 10 === 0 || minute === ACTIVITY_MINUTES - 1);
  return (
    <>
      <svg
        className="activity"
        viewBox={`0 0 ${ACTIVITY_MINUTES - 1} 100`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path d={`M0 100L${points.join("L")}V100z`} />
      </svg>
      <p className="activity-peak">Busiest minute: {formatCount(highest)} trips in shown modes</p>
    </>
  );
}
