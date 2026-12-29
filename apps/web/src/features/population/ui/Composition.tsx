import type { Palette } from "../../map/palette";
import { STATES } from "../engine/presence";
import { formatPeople, STATE_NAMES } from "./labels";

type Props = {
  /** Thousandths of residents in the order of `STATE_NAMES`. */
  values: readonly number[];
  colors: Palette;
  label: string;
};

/** What a group of residents does right now: a bar for the shares, a list for the numbers. */
export function Composition({ values, colors, label }: Props) {
  const total = values.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return null;
  const start = values.map((_, state) =>
    values.slice(0, state).reduce((sum, value) => sum + value, 0),
  );
  return (
    <figure className="composition" aria-label={label}>
      <svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">
        {values.map((value, state) => (
          <rect
            key={state}
            x={((start[state] ?? 0) / total) * 100}
            width={(value / total) * 100}
            height="10"
            fill={colors.states[state]}
          />
        ))}
      </svg>
      <dl>
        {values.map((value, state) => (
          <div key={state}>
            <dt>
              <span className="state-mark" style={{ background: colors.states[state] }} />
              {STATE_NAMES[state]}
            </dt>
            <dd>
              {formatPeople(value)}{" "}
              <span className="composition-share">{share(value / total)}</span>
            </dd>
          </div>
        ))}
      </dl>
    </figure>
  );
}

const share = (value: number) =>
  value > 0 && value < 0.01 ? "<1%" : `${Math.round(value * 100)}%`;

type CourseProps = {
  /** Residents by [minute × state], see `PresenceEvaluator.course`. */
  course: Float64Array;
  colors: Palette;
};

/** The modelled day behind the time slider: everybody who is not at home, by activity. */
export function CourseCurve({ course, colors }: CourseProps) {
  const minutes = course.length / STATES;
  const step = 10;
  const points = Array.from({ length: Math.floor(minutes / step) + 1 }, (_, index) =>
    Math.min(index * step, minutes - 1),
  );
  // Home is state 0. The others are stacked from the bottom, the way first.
  const order = [5, 1, 2, 3, 4];
  const away = (minute: number, count: number) =>
    order.slice(0, count).reduce((sum, state) => sum + (course[minute * STATES + state] ?? 0), 0);
  const highest = Math.max(...points.map((minute) => away(minute, order.length)));
  const line = (count: number) =>
    points.map((minute) => `${minute} ${100 - (away(minute, count) / highest) * 100}`);
  return (
    <svg
      className="activity course"
      viewBox={`0 0 ${minutes - 1} 100`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {order.map((state, index) => (
        <path
          key={state}
          d={`M${line(index + 1).join("L")}L${line(index).reverse().join("L")}z`}
          style={{ fill: colors.states[state] }}
        />
      ))}
    </svg>
  );
}
