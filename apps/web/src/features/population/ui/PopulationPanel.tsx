import { useMemo, type ReactNode } from "react";
import type { FlowChoice, PopulationState } from "../../../app/state";
import { palettes, type Palette, type Theme } from "../../map/palette";
import { TRAVELLING } from "../engine/presence";
import type { Population } from "../model";
import { MEASURES, measureInfo, type Measure } from "../measures";
import { Composition } from "./Composition";
import { dayText, formatPeople } from "./labels";
import { usePopulation } from "./usePopulation";

type Props = {
  population: Population;
  state: PopulationState;
  theme: Theme;
  onChange: (change: Partial<PopulationState>) => void;
  onExplain: () => void;
  /** Controls of the residents on foot. */
  walkers?: ReactNode;
};

const FLOWS: readonly (readonly [FlowChoice, string])[] = [
  ["all", "All purposes"],
  ["work", "Work"],
  ["education", "Education"],
  ["errand", "Errands"],
  ["leisure", "Leisure"],
  ["none", "Do not show"],
];

export function PopulationPanel(props: Props) {
  const { population, state, theme, onChange, onExplain } = props;
  const colors = palettes[theme];
  const status = usePopulation(population, (view) => view.status);
  const day = usePopulation(population, (view) => view.day);
  const fixture = usePopulation(population, (view) => view.manifest?.profile === "fixture");
  return (
    <div className="population-panel">
      <p>
        <strong>Fictional residents.</strong> Based on official age and household statistics. None
        of them exists, and nobody was tracked.
      </p>
      {status === "loading" && <p role="status">Loading the population…</p>}
      {fixture && (
        <p>
          <strong>Test extract:</strong> Appenzell Innerrhoden and Ausserrhoden only.
        </p>
      )}
      {status === "ready" && !day && (
        <p role="status">
          The timetable clock is unavailable. Only resident density is independent of the clock.
        </p>
      )}
      {status === "failed" && (
        <p role="alert">
          The population could not be loaded.{" "}
          <button
            type="button"
            className="link-button"
            onClick={() => {
              population.open();
            }}
          >
            Load again
          </button>
        </p>
      )}
      {day && (
        <p className="model-day" data-modelled={day.modelled} data-testid="model-day">
          {dayText(day)}
          {!day.modelled && (
            <button
              type="button"
              className="text-button"
              onClick={() => {
                population.goToModelDay();
              }}
            >
              Go to the next modelled day
            </button>
          )}
        </p>
      )}
      {status === "ready" && props.walkers}
      {status === "ready" && <CountryNow population={population} colors={colors} />}
      <fieldset>
        <legend>Colour communes by</legend>
        {MEASURES.map((measure) => (
          <label key={measure} className="option">
            <input
              type="radio"
              name="measure"
              value={measure}
              checked={state.measure === measure}
              onChange={() => {
                onChange({ measure });
              }}
            />
            {measureInfo[measure].label}
          </label>
        ))}
        <MeasureScale measure={state.measure} colors={colors} />
      </fieldset>
      <fieldset>
        <legend>Trips that start in this hour</legend>
        <label className="flow-choice">
          <span>Purpose</span>
          <select
            value={state.flows}
            onChange={(event) => {
              const choice = FLOWS.find(([value]) => value === event.target.value);
              if (choice) onChange({ flows: choice[0] });
            }}
          >
            {FLOWS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {state.flows !== "none" && <FlowLegend colors={colors} />}
      </fieldset>
      <fieldset>
        <legend>Timetable</legend>
        <label className="option">
          <input
            type="checkbox"
            checked={state.vehicles}
            onChange={() => {
              onChange({ vehicles: !state.vehicles });
            }}
          />
          Scheduled vehicles
        </label>
        <p className="fact-note">
          A separate source. The model does not put anybody on a train or bus.
        </p>
      </fieldset>
      <button type="button" className="text-button" onClick={onExplain}>
        How the population is made
      </button>
    </div>
  );
}

function CountryNow({ population, colors }: { population: Population; colors: Palette }) {
  const presence = usePopulation(population, (view) => view.presence);
  const manifest = usePopulation(population, (view) => view.manifest);
  const states = useMemo(() => {
    const course = population.loaded?.course;
    if (!presence || !course) return null;
    const row = presence.minute * (TRAVELLING + 1);
    return Array.from(course.subarray(row, row + TRAVELLING + 1));
  }, [population, presence]);
  if (!states || !manifest) return null;
  return (
    <>
      <Composition values={states} colors={colors} label="What the fictional residents do now" />
      <p className="fact-note">
        {formatPeople(states.reduce((sum, value) => sum + value, 0))} estimated residents,
        calculated from {manifest.residentRecords.toLocaleString("en-CH")} records.
      </p>
    </>
  );
}

export function MeasureScale({ measure, colors }: { measure: Measure; colors: Palette }) {
  const { breaks, scale, unit, explanation } = measureInfo[measure];
  const steps = scale === "diverging" ? colors.change : colors.density;
  const sign = (value: number) => (value > 0 ? `+${value}` : `−${-value}`);
  return (
    <div className="measure-scale">
      <ol
        className={scale === "diverging" ? "density-scale diverging" : "density-scale"}
        aria-label={`Colours: ${unit}`}
      >
        {steps.map((color, index) => (
          <li key={color}>
            <span style={{ background: color }} />
            {scale === "diverging"
              ? index === 0
                ? "less"
                : sign(breaks[index - 1] ?? 0)
              : index === 0
                ? "0"
                : breaks[index - 1]}
          </li>
        ))}
      </ol>
      <p className="fact-note">
        {explanation}, {unit}.
      </p>
    </div>
  );
}

function FlowLegend({ colors }: { colors: Palette }) {
  return (
    <div className="flow-legend">
      <svg viewBox="0 0 76 34" aria-hidden="true">
        <defs>
          <linearGradient id="flow-fade">
            <stop offset="0" stopColor={colors.flow} stopOpacity="0.15" />
            <stop offset="1" stopColor={colors.flow} />
          </linearGradient>
        </defs>
        <path d="M4 27Q30 1 56 20" fill="none" stroke="url(#flow-fade)" strokeWidth="4" />
        <circle cx="66" cy="24" r="6" fill="none" stroke={colors.flow} strokeWidth="2" />
      </svg>
      <p className="fact-note">
        From faint to strong is the direction, thicker means more trips. Rings are trips within a
        commune. The arcs link two places and are not routes. Only the largest are drawn; select a
        commune to see its own.
      </p>
    </div>
  );
}
