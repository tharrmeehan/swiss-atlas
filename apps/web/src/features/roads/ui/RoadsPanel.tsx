import type { ReactNode } from "react";
import type { RoadsState } from "../../../app/state";
import { formatCount } from "../../../domain/format";
import { palettes, type Palette, type Theme } from "../../map/palette";
import type { Population } from "../../population/model";
import { dayText } from "../../population/ui/labels";
import { usePopulation } from "../../population/ui/usePopulation";
import { BREAKS, type RoadMeasure } from "../engine/host";
import type { Roads } from "../model";
import { ABSENT } from "./CarDetails";
import { MEASURE_LABEL, percent, RUN_LABEL } from "./labels";
import { useRoads } from "./useRoads";

type Props = {
  roads: Roads;
  population: Population;
  state: RoadsState;
  theme: Theme;
  onChange: (change: Partial<RoadsState>) => void;
  onFollowDriver: () => void;
  /** Go to the moment with the most cars and show the country. */
  onVisit: () => void;
  onExplain: () => void;
};

/** Switches, legend and counts of the simulated cars. */
export function RoadsPanel(props: Props) {
  const { roads, population, state, theme, onChange } = props;
  const colors = palettes[theme];
  const status = useRoads(roads, (view) => view.status);
  const hours = useRoads(roads, (view) => view.hours);
  const manifest = useRoads(roads, (view) => view.manifest);
  const people = usePopulation(population, (view) => view.status);
  const closed = useRoads(roads, (view) => view.closed);
  const now = useRoads(roads, (view) => view.now);
  const failed = status === "failed" || people === "failed";
  const missing = Object.values(hours).includes("failed");
  const ready = status === "ready";
  const again = (
    <button
      type="button"
      className="link-button"
      onClick={() => {
        roads.retry();
      }}
    >
      Load again
    </button>
  );
  if (status === "absent") {
    return (
      <div className="population-panel roads-panel">
        <p>
          <strong>Simulated cars.</strong> {ABSENT}
        </p>
      </div>
    );
  }
  return (
    <div className="population-panel roads-panel">
      <p>
        <strong>Simulated cars.</strong>{" "}
        {manifest
          ? `${formatCount(manifest.drives)} drives of ${formatCount(manifest.residents)} fictional residents on a weekday, one car for each car.`
          : "Drives of the fictional residents on a weekday."}{" "}
        Nothing here was measured on a road.
      </p>
      {!ready && !failed && <p role="status">Loading roads and cars…</p>}
      {failed && <p role="alert">The simulated cars could not be loaded. {again}</p>}
      {ready && missing && (
        <p role="alert">The cars of an hour could not be loaded, so they are missing. {again}</p>
      )}
      {ready && closed && (
        <p className="model-day" data-modelled="false">
          {dayText({ modelled: false, reason: closed })}. Nobody drives.
          <button
            type="button"
            className="text-button"
            onClick={() => {
              population.goToModelDay();
            }}
          >
            Go to the next modelled day
          </button>
        </p>
      )}
      <div className="roads-actions">
        <button
          type="button"
          className="button"
          disabled={!ready || !now}
          onClick={props.onFollowDriver}
        >
          Follow a driver
        </button>
        <button type="button" className="text-button" disabled={!ready} onClick={props.onVisit}>
          Busiest minute of the day
        </button>
      </div>
      {ready && !closed && <Now roads={roads} />}
      <fieldset>
        <legend>Colour roads by</legend>
        {(["use", "wait"] as const).map((measure) => (
          <Choice
            key={measure}
            name="measure"
            checked={state.measure === measure}
            onChange={() => {
              onChange({ measure });
            }}
          >
            {MEASURE_LABEL[measure]}
          </Choice>
        ))}
        <Choice
          name="measure"
          checked={state.measure === null}
          onChange={() => {
            onChange({ measure: null });
          }}
        >
          Nothing
        </Choice>
        {state.measure && <RoadScale colors={colors} measure={state.measure} />}
      </fieldset>
      <fieldset>
        <legend>Show</legend>
        <Option
          checked={state.cars}
          onChange={(cars) => {
            onChange({ cars });
          }}
        >
          Every car
        </Option>
        <Option
          checked={state.vehicles}
          onChange={(vehicles) => {
            onChange({ vehicles });
          }}
        >
          Scheduled vehicles
        </Option>
        <Option
          checked={state.walkers}
          onChange={(walkers) => {
            onChange({ walkers });
          }}
        >
          Fictional walkers
        </Option>
      </fieldset>
      <fieldset>
        <legend>Jams</legend>
        {(["jams", "free"] as const).map((run) => (
          <Choice
            key={run}
            name="run"
            checked={state.run === run}
            onChange={() => {
              onChange({ run });
            }}
          >
            {RUN_LABEL[run]}
          </Choice>
        ))}
        <p className="fact-note">
          The same cars, starts and routes. On free roads nobody is in the way, so the difference is
          what the jams cost.
        </p>
      </fieldset>
      {manifest && (
        <p className="fact-note" data-testid="count-comparison">
          At {formatCount(manifest.comparison.stations)} federal counting stations, the model has{" "}
          {percent(manifest.comparison.totalRatio)} of the cars counted on a weekday. It has only
          residents: no foreign cars, deliveries or through traffic.
        </p>
      )}
      <button type="button" className="text-button" onClick={props.onExplain}>
        How the cars are made
      </button>
    </div>
  );
}

function Now({ roads }: { roads: Roads }) {
  const now = useRoads(roads, (view) => view.now);
  const run = useRoads(roads, (view) => view.run);
  const failed = useRoads(roads, ({ hours }) => Object.values(hours).includes("failed"));
  // Zero would be a claim, so whatever is not there says so.
  const none = failed ? "Not loaded" : "Loading…";
  return (
    <dl className="run-numbers" data-testid="cars-now" aria-label="Simulated cars now">
      <Number label="Cars on the road" value={now ? formatCount(now.driving) : none} />
      {run === "jams" && (
        <Number label="Waiting in jams" value={now ? formatCount(now.waiting) : none} />
      )}
    </dl>
  );
}

function Number({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

type ToggleProps = { checked: boolean; children: ReactNode };

function Option(props: ToggleProps & { onChange: (checked: boolean) => void }) {
  return (
    <label className="option">
      <input
        type="checkbox"
        checked={props.checked}
        onChange={() => {
          props.onChange(!props.checked);
        }}
      />
      <span>{props.children}</span>
    </label>
  );
}

function Choice(props: ToggleProps & { name: string; onChange: () => void }) {
  return (
    <label className="option">
      <input type="radio" name={props.name} checked={props.checked} onChange={props.onChange} />
      <span>{props.children}</span>
    </label>
  );
}

/** Wider as well as stronger, so that colour is not the only difference. */
export function RoadScale({ colors, measure }: { colors: Palette; measure: RoadMeasure }) {
  const breaks = BREAKS[measure];
  const text = (value: number) =>
    measure === "use" ? formatCount(value) : value < 60 ? `${value} s` : `${value / 60} min`;
  const steps = [
    { label: measure === "use" ? "0" : "none", color: colors.carRoad, width: 1 },
    ...breaks.map((limit, index) => ({
      label: `${text(limit)}+`,
      color: (measure === "use" ? colors.carUse : colors.carWait)[index] ?? colors.carRoad,
      width: 2 + index * 1.6,
    })),
  ];
  return (
    <div className="use-scale">
      <ol
        aria-label={
          measure === "use"
            ? "Simulated cars per direction in the hour shown"
            : "Average wait at the end of a road"
        }
      >
        {steps.map(({ label, color, width }) => (
          <li key={label}>
            <svg viewBox="0 0 40 10" preserveAspectRatio="none" aria-hidden="true">
              <path d="M0 5h40" stroke={color} strokeWidth={width} />
            </svg>
            {label}
          </li>
        ))}
        <li>
          <svg viewBox="0 0 40 10" preserveAspectRatio="none" aria-hidden="true">
            <path d="M0 5h40" stroke={colors.carRoad} strokeWidth="1" strokeDasharray="4 5" />
          </svg>
          unknown
        </li>
      </ol>
      <p className="fact-note">
        {measure === "use"
          ? "Simulated cars that enter each direction in the hour shown. A busy road can still flow freely."
          : "How long the average car waits behind others at the end of a road, at the time shown."}
      </p>
    </div>
  );
}

/** Cars on the road through the day, behind the time slider. */
export function CarCurve({ course }: { course: readonly number[] }) {
  const highest = Math.max(...course);
  if (highest === 0) return null;
  const points = course
    .map((count, minute) => `${minute} ${100 - (count / highest) * 100}`)
    .filter((_, minute) => minute % 5 === 0 || minute === course.length - 1);
  return (
    <>
      <svg
        className="activity"
        viewBox={`0 0 ${course.length - 1} 100`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path d={`M0 100L${points.join("L")}V100z`} />
      </svg>
      <p className="activity-peak">Busiest minute: {formatCount(highest)} simulated cars</p>
    </>
  );
}
