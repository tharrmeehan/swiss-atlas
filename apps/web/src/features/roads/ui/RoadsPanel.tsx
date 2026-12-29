import type { ReactNode } from "react";
import type { RoadsState } from "../../../app/state";
import { formatCount } from "../../../domain/format";
import { palettes, type Palette, type Theme } from "../../map/palette";
import type { Population } from "../../population/model";
import { usePopulation } from "../../population/ui/usePopulation";
import { dayText } from "../../population/ui/labels";
import { CAR_ZOOM, USE_BREAKS, type Roads } from "../model";
import { durationText, kilometres, runLabel } from "./labels";
import { useRoads } from "./useRoads";

type Props = {
  roads: Roads;
  population: Population;
  state: RoadsState;
  theme: Theme;
  zoom: number;
  /** Name of the region. */
  region: string;
  onChange: (change: Partial<RoadsState>) => void;
  onFollowDriver: () => void;
  /** Go to the region, at a minute with many cars. */
  onVisit: () => void;
  onExplain: () => void;
};

/** Switches, legend and counts of the simulated cars. */
export function RoadsPanel(props: Props) {
  const { roads, population, state, theme, region, onChange } = props;
  const colors = palettes[theme];
  const status = useRoads(roads, (view) => view.status);
  const files = useRoads(roads, (view) => view.files);
  const manifest = useRoads(roads, (view) => view.manifest);
  const outside = useRoads(roads, (view) => view.outside);
  const people = usePopulation(population, (view) => view.status);
  const closed = useRoads(roads, (view) => view.closed);
  const now = useRoads(roads, (view) => view.now);
  const failed = status === "failed" || people === "failed";
  const missing = Object.values(files).includes("failed");
  const ready = status === "ready";
  const comparison = manifest?.comparison ?? null;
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
  return (
    <div className="population-panel roads-panel">
      <p>
        <strong>Simulated cars.</strong> Some fictional residents of {region} drive their tours of
        the day on mapped roads. No real car, driver or count is shown.
      </p>
      {!ready && !failed && <p role="status">Loading roads and drives…</p>}
      {failed && <p role="alert">The simulated cars could not be loaded. {again}</p>}
      {ready && missing && (
        <p role="alert">
          Routes for a part of the day could not be loaded, so some cars are missing. {again}
        </p>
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
      {ready && outside && (
        <p className="model-day" data-testid="roads-outside">
          Roads mapped · No simulated trips for this area.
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
          Busiest minute in {region}
        </button>
      </div>
      {ready && now && <Now roads={roads} />}
      <fieldset>
        <legend>Show</legend>
        <Option
          checked={state.use}
          onChange={(use) => {
            onChange({ use });
          }}
        >
          Cars per road, last {manifest?.windowMinutes ?? 15} minutes
        </Option>
        {state.use && <UseScale colors={colors} minutes={manifest?.windowMinutes ?? 15} />}
        <Option
          checked={state.cars}
          onChange={(cars) => {
            onChange({ cars });
          }}
        >
          Cars
          {state.cars && props.zoom < CAR_ZOOM && (
            <span className="fact-note">Zoom in to see single cars</span>
          )}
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
      {comparison && (
        <fieldset>
          <legend>Run</legend>
          {(["free", "limited"] as const).map((run) => (
            <label key={run} className="option">
              <input
                type="radio"
                name="run"
                checked={state.run === run}
                onChange={() => {
                  onChange({ run });
                }}
              />
              {runLabel(run, manifest)}
            </label>
          ))}
          <p className="fact-note">
            The same {formatCount(comparison.journeys)} drives, roads and departures. In the second
            run only one car every {durationText(comparison.headwayS * 1000)} leaves each tube of{" "}
            {comparison.name}. The limit is made up to show how waiting works. It is no forecast.
          </p>
          <dl className="run-numbers" data-testid="comparison">
            <Number label="Drives that pass" value={formatCount(comparison.journeysThrough)} />
            <Number label="of them wait" value={formatCount(comparison.journeysWaiting)} />
            <Number
              label="Extra time, median and 95%"
              value={`${durationText(comparison.medianExtraThroughS * 1000)}, ${durationText(comparison.p95ExtraThroughS * 1000)}`}
            />
            <Number label="Longest wait" value={durationText(comparison.longestWaitS * 1000)} />
            <Number label="Most waiting at once" value={formatCount(comparison.mostWaiting)} />
            <Number
              label="Completed drives"
              value={`${formatCount(comparison.completedFree)} and ${formatCount(comparison.completedLimited)}`}
            />
          </dl>
        </fieldset>
      )}
      <button type="button" className="text-button" onClick={props.onExplain}>
        How the cars are made
      </button>
    </div>
  );
}

function Now({ roads }: { roads: Roads }) {
  const now = useRoads(roads, (view) => view.now);
  const known = useRoads(roads, (view) => view.known);
  const run = useRoads(roads, (view) => view.run);
  const manifest = useRoads(roads, (view) => view.manifest);
  const failed = useRoads(roads, ({ files }) => Object.values(files).includes("failed"));
  if (!now || !manifest) return null;
  // Whatever needs the routes of this hour says so while they are not there. Zero would be a claim.
  const unless = (value: string) => (known ? value : failed ? "Not loaded" : "Loading…");
  return (
    <dl className="run-numbers" data-testid="cars-now" aria-label="Simulated cars now">
      <Number label="Cars on the road" value={formatCount(now.driving)} />
      {run === "limited" && (
        <Number
          label={`Waiting at ${manifest.comparison?.name ?? ""}`}
          value={unless(formatCount(now.queueing))}
        />
      )}
      <Number label="Arrived, waiting for the plan" value={formatCount(now.early)} />
      <Number
        label={`Vehicle-km in ${manifest.windowMinutes} min`}
        value={unless(kilometres(now.vehicleKm * 1000))}
      />
      {now.partial && (
        <p className="fact-note">The day began less than {manifest.windowMinutes} minutes ago.</p>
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

function Option(props: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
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

/** Wider as well as stronger, so that colour is not the only difference. */
export function UseScale({ colors, minutes }: { colors: Palette; minutes: number }) {
  const steps = [
    { label: "0", color: colors.carRoad, width: 1 },
    ...USE_BREAKS.map((limit, index) => ({
      label: index === USE_BREAKS.length - 1 ? `${limit}+` : String(limit),
      color: colors.carUse[index] ?? colors.carRoad,
      width: 2 + index * 1.6,
    })),
  ];
  return (
    <div className="use-scale">
      <ol aria-label={`Simulated cars per direction in ${minutes} minutes`}>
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
        Simulated cars that entered each direction in the last {minutes} minutes. One car per
        record, so this is how busy the model is, not real traffic. A busy road can still flow
        freely.
      </p>
    </div>
  );
}

/** Cars on the road through the day, behind the time slider. */
export function CarCurve({ course }: { course: Uint32Array }) {
  const highest = Math.max(...course);
  if (highest === 0) return null;
  const points = Array.from(course)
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
