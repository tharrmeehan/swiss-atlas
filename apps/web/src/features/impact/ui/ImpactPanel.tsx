import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ImpactController, Loaded } from "../../../app/useImpact";
import { formatCount, formatDate } from "../../../domain/format";
import type { Palette } from "../../map/palette";
import type { CompareMode } from "../../scenarios/rendering/comparison";
import { BUDGETS, summarizeAccess } from "../engine/access";
import type { Place } from "../engine/dataset";
import { summarizeFootprint } from "../engine/footprint";
import type { ImpactView } from "../engine/metrics";
import {
  modeChanges,
  PERIODS,
  select,
  SMALL_COHORT,
  summarizeTravelers,
  UNCLASSIFIED,
  type PeriodId,
} from "../engine/travelers";
import { SCALES } from "../rendering/points";
import { kilograms, minutes, plural, signed } from "./format";
import { footprintWords, reachWords, travelerWords } from "./words";

type Props = {
  impact: ImpactController;
  colors: Palette;
  compareMode: CompareMode;
  onCompareMode: (mode: CompareMode) => void;
  onSelectOrigin: (id: string) => void;
  /** Bring the origins into view. */
  onShowRegion: () => void;
  onRun: () => void;
  onRestore: () => void;
  onClose: () => void;
};

const VIEWS: readonly (readonly [ImpactView, string])[] = [
  ["reach", "Reach"],
  ["travelers", "Travelers"],
  ["footprint", "CO₂e"],
];
const MODES: readonly (readonly [CompareMode, string])[] = [
  ["baseline", "Baseline"],
  ["scenario", "Scenario"],
  ["difference", "Difference"],
];

/** What one canceled train means for places, people and emissions. The map stays where it is. */
export function ImpactPanel(props: Props) {
  const { impact, colors, compareMode, onCompareMode, onShowRegion, onRun, onRestore } = props;
  const { experiment, kind, status, view } = impact;
  const back = useRef<HTMLButtonElement>(null);
  // It replaces the panel that was scrolled and had the focus.
  useEffect(() => {
    back.current?.closest(".layers")?.scrollTo(0, 0);
    back.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="population-panel impact-panel" data-testid="impact-panel">
      <button ref={back} type="button" className="text-button" onClick={props.onClose}>
        ← Back to Scenario Lab
      </button>
      {kind === "example" ? (
        <p className="impact-invented">
          <strong>Worked example with invented numbers.</strong> No place, person or emission factor
          in it is real. It runs through the same calculations as the pilot and is on no map.
        </p>
      ) : (
        <p data-testid="impact-scenario">
          <strong>Regional impact · Hypothetical.</strong>{" "}
          {experiment
            ? `${formatDate(experiment.serviceDate)}. ${impact.changes.join(". ")}.`
            : "What a scenario means for places, travelers and emissions."}
        </p>
      )}

      {status === "none" && (
        <Notice text="No scenario is active: this is the planned timetable. Run a scenario to compare it. The origin and budget you chose are kept.">
          <button type="button" className="scenario-chip" onClick={onRun}>
            Run scenario
          </button>
        </Notice>
      )}
      {status === "stale" && (
        <Notice text="The draft was edited after the last run, so its numbers are gone. Run it again to compare.">
          <button type="button" className="scenario-chip" onClick={onRun}>
            Run scenario
          </button>
        </Notice>
      )}
      {status === "unsupported" && (
        <Notice text="A closed road changes no train, and this analysis covers trains only. Cancel or delay a train to see its regional impact.">
          <button type="button" className="scenario-chip" onClick={props.onClose}>
            Choose a train
          </button>
        </Notice>
      )}

      {status === "ready" && (
        <>
          <div className="views" role="group" aria-label="Analysis">
            {VIEWS.map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={view === value}
                onClick={() => {
                  impact.setView(value);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {view === "reach" ? <ReachChoice impact={impact} /> : <TripChoice impact={impact} />}
          <div className="views impact-compare" role="group" aria-label="Comparison view">
            {MODES.map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={compareMode === value}
                onClick={() => {
                  onCompareMode(value);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {impact.closesRoad && (
            <p className="fact-note">
              The closed road of this scenario is not part of the analysis. It covers trains only.
            </p>
          )}
          {view === "reach" && <Reach {...props} />}
          {view === "travelers" && <Travelers {...props} />}
          {view === "footprint" && <Footprint {...props} />}
          {kind === "pilot" && (
            <Legend
              view={view}
              mode={compareMode}
              colors={colors}
              chosen={impact.originId !== null}
            />
          )}
          <Method impact={impact} />
          <div className="scenario-io-actions">
            {kind === "pilot" && (
              <>
                <button type="button" className="text-button" onClick={onShowRegion}>
                  Show region
                </button>
                <button type="button" className="text-button" onClick={onRestore}>
                  Restore baseline
                </button>
              </>
            )}
            <button
              type="button"
              className="text-button"
              disabled={!impact.settled}
              onClick={() => {
                download(impact.exportCsv(), "text/csv;charset=utf-8");
              }}
            >
              Export CSV
            </button>
            <button
              type="button"
              className="text-button"
              disabled={!impact.settled}
              onClick={() => {
                download(impact.exportManifest(), "application/json");
              }}
            >
              Export manifest
            </button>
          </div>
          {experiment && impact.settled && (
            <p className="fact-note">
              Experiment <code>{experiment.id}</code>
            </p>
          )}
        </>
      )}
      <button
        type="button"
        className="text-button"
        onClick={() => {
          impact.showExample(kind === "pilot");
        }}
      >
        {kind === "pilot" ? "Open the worked example (invented)" : "Back to the pilot"}
      </button>
    </div>
  );
}

function Notice({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <div className="impact-notice" role="status" data-testid="impact-notice">
      <p>{text}</p>
      {children}
    </div>
  );
}

/** Loading and failure of one part. The rest of the page and the map keep working. */
function Pending({
  what,
  part,
  onRetry,
}: {
  what: string;
  part: Exclude<Loaded<unknown>, { state: "ready" }>;
  onRetry: () => void;
}) {
  return part.state === "loading" ? (
    <p role="status">Loading {what}…</p>
  ) : (
    <div className="impact-notice" role="alert">
      <p>
        {what.charAt(0).toUpperCase() + what.slice(1)} could not be loaded: {part.message}
      </p>
      <button type="button" className="text-button" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

function ReachChoice({ impact }: { impact: ImpactController }) {
  const { budget, departure, kind } = impact;
  return (
    <fieldset>
      <legend className="visually-hidden">Reach</legend>
      <div className="scenario-presets" role="group" aria-label="Travel time budget">
        {BUDGETS.map((value) => (
          <button
            key={value}
            type="button"
            className="scenario-chip"
            aria-pressed={budget === value}
            onClick={() => {
              impact.setBudget(value);
            }}
          >
            {value} min
          </button>
        ))}
      </div>
      {departure && (
        <div className="impact-departure">
          <label>
            Depart at{" "}
            <input
              type="time"
              value={departure.time}
              disabled={kind === "example"}
              onChange={(event) => {
                if (event.target.value) impact.setDeparture(event.target.value);
              }}
            />
          </label>
          {departure.chosen && (
            <button
              type="button"
              className="text-button"
              onClick={() => {
                impact.setDeparture(null);
              }}
            >
              Back to the train
            </button>
          )}
          <span className="fact-note">
            {kind === "example"
              ? "Fixed in the example."
              : `${
                  departure.chosen
                    ? "Fixed by you."
                    : impact.changesTrains
                      ? "When the first changed train leaves."
                      : "When the train suggested by Scenario Lab leaves. This scenario changes none."
                } The clock of the map does not move it.`}
          </span>
        </div>
      )}
    </fieldset>
  );
}

const MODE_NAMES: Record<string, string> = {
  rail: "Train",
  bus: "Bus",
  tram: "Tram",
  [UNCLASSIFIED]: "No trip",
};
const modeName = (mode: string) => MODE_NAMES[mode] ?? mode;

function TripChoice({ impact }: { impact: ImpactController }) {
  const { filters, setFilters } = impact;
  return (
    <div className="scenario-window">
      <label className="scenario-field">
        <span>Mode before</span>
        <select
          aria-label="Mode before"
          value={filters.mode ?? ""}
          onChange={({ target }) => {
            setFilters({
              ...(target.value ? { mode: target.value } : {}),
              ...(filters.period ? { period: filters.period } : {}),
            });
          }}
        >
          <option value="">All</option>
          <option value="rail">Train</option>
          <option value={UNCLASSIFIED}>No trip before</option>
        </select>
      </label>
      <label className="scenario-field">
        <span>Planned departure</span>
        <select
          aria-label="Planned departure"
          value={filters.period ?? ""}
          onChange={({ target }) => {
            setFilters({
              ...(filters.mode ? { mode: filters.mode } : {}),
              ...(target.value ? { period: target.value as PeriodId } : {}),
            });
          }}
        >
          <option value="">Whole day</option>
          {PERIODS.map(({ id, label }) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

function Headline({ children }: { children: string }) {
  return (
    <p className="impact-headline" role="status" data-testid="impact-headline">
      {children}
    </p>
  );
}

function Reach({ impact, onSelectOrigin }: Props) {
  const { reach, budget, departure, kind, originId } = impact;
  if (reach.state !== "ready") {
    return <Pending what="the reachable stations" part={reach} onRetry={impact.retry} />;
  }
  const { data } = reach;
  const rows = data.origins.map((place, index) => ({
    place,
    ...summarizeAccess(data, index, budget),
  }));
  const partial = rows.some(({ unknown }) => unknown > 0);
  return (
    <>
      <Headline>
        {reachWords(
          data,
          budget,
          departure?.time ?? "",
          kind === "pilot" ? "station areas" : "destinations",
          impact.changesTrains,
        )}
      </Headline>
      <ImpactTable
        caption={`${kind === "pilot" ? "Station areas" : "Destinations"} reachable within ${budget} minutes, by origin`}
        first="From"
        columns={["Before", "After", "Change"]}
        selected={originId}
        onSelect={onSelectOrigin}
        order={{ column: 2, down: false }}
        rows={rows.map(({ place, before, after, change, comparable, eligible }) => ({
          place,
          note: comparable < eligible ? `${comparable} of ${eligible} comparable` : undefined,
          cells: [
            cell(before, formatCount),
            cell(after, formatCount),
            cell(change, (value) => signed(value)),
          ],
        }))}
      />
      {partial && (
        <p className="fact-note">
          Counts cover only destinations known in both runs. That set can differ between budgets.
        </p>
      )}
    </>
  );
}

function Travelers({ impact, onSelectOrigin }: Props) {
  const { origins, trips, originId } = impact;
  const all = summarizeTravelers(trips);
  const changes = modeChanges(trips);
  const rows = origins.map((place) => ({
    place,
    summary: summarizeTravelers(select(trips, { originId: place.id })),
  }));
  const switched = changes.some(({ before, after }) => before !== after);
  return (
    <>
      <Headline>{travelerWords(origins, trips)}</Headline>
      <ImpactTable
        caption="Trips by origin: lost ones, and minutes of later arrival"
        first="From"
        columns={["Lost", "Median", "Later, sum"]}
        selected={originId}
        onSelect={onSelectOrigin}
        order={{ column: 2, down: true }}
        rows={rows.map(({ place, summary: { trips: count, lost, delay, completed } }) => ({
          place,
          note:
            count === 0
              ? "No sampled trips"
              : `${plural(count, "trip")}${completed < SMALL_COHORT ? " · small sample" : ""}`,
          cells: [
            cell(count === 0 ? undefined : lost, formatCount),
            cell(delay?.median, (value) => `${signed(value, minutes)} min`),
            cell(delay?.positive, (value) => `${minutes(value)} min`),
          ],
        }))}
      />
      <Outcomes summary={all} />
      <details>
        <summary>Mode before and after</summary>
        <table className="coverage impact-modes">
          <thead>
            <tr>
              <th scope="col">Before</th>
              <th scope="col">After</th>
              <th scope="col">Trips</th>
            </tr>
          </thead>
          <tbody>
            {changes.map(({ before, after, trips: count }) => (
              <tr key={`${before}>${after}`}>
                <td>{modeName(before)}</td>
                <td>{modeName(after)}</td>
                <td>{formatCount(count)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!switched && (
          <p className="fact-note">
            Nobody switches mode. The scenario replans trains only, so a bus or car that people
            might take instead is not known.
          </p>
        )}
      </details>
    </>
  );
}

function Outcomes({ summary }: { summary: ReturnType<typeof summarizeTravelers> }) {
  const { coverage, lossRate, delay } = summary;
  const share = ({ numerator, denominator }: typeof coverage) =>
    denominator === 0
      ? "Not available"
      : `${formatCount(numerator)} of ${formatCount(denominator)}`;
  const facts: [string, string][] = [
    ["Decided trips", share(coverage)],
    ["Completed in both", `${formatCount(summary.completed)} (${formatCount(summary.unchanged)} unchanged)`],
    ["Lost, of completed before", share(lossRate)],
    ["Gained", formatCount(summary.gained)],
    ["Completed in neither", formatCount(summary.incomplete)],
    ["Taken out by the scenario", formatCount(summary.removed)],
    ["Undecided", formatCount(summary.unresolved)],
    ["People affected", formatCount(summary.people)],
    ["Delay, median and p95", delay ? `${signed(delay.median, minutes)} and ${signed(delay.p95, minutes)} min` : "Not available"],
    ["Delay, net sum", delay ? `${signed(delay.net, minutes)} min` : "Not available"],
  ]; // prettier-ignore
  return (
    <details>
      <summary>All trips of this selection</summary>
      <dl className="run-numbers" data-testid="impact-outcomes">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p className="fact-note">
        Sampled trips and synthetic people, not weighted. Delays cover completed pairs only: a lost
        trip has no arrival to compare.
      </p>
    </details>
  );
}

function Footprint({ impact, onSelectOrigin }: Props) {
  const { register, ledger, origins, originId, kind } = impact;
  if (register.state !== "ready" || !ledger) {
    return (
      <Pending
        what="the emission factors"
        part={register.state === "ready" ? { state: "loading" } : register}
        onRetry={impact.retry}
      />
    );
  }
  const all = summarizeFootprint(ledger.trips);
  const [rail] = register.data.factors;
  return (
    <>
      <Headline>{footprintWords(all)}</Headline>
      <ImpactTable
        caption="Travel emissions of completed pairs in kg CO₂e, by origin"
        first="From"
        columns={["Before", "After", "Change"]}
        selected={originId}
        onSelect={onSelectOrigin}
        order={{ column: 2, down: true }}
        rows={origins.map((place) => {
          const summary = summarizeFootprint(
            ledger.trips.filter(({ trip }) => trip.originId === place.id),
          );
          return {
            place,
            note:
              summary.completedPairs === 0
                ? "No completed pairs"
                : summary.quantifiedPairs < summary.completedPairs
                  ? `${summary.quantifiedPairs} of ${plural(summary.completedPairs, "pair")} known`
                  : plural(summary.completedPairs, "pair"),
            cells: [
              cell(summary.total?.before, kilograms),
              cell(summary.total?.after, kilograms),
              cell(summary.total?.change, (value) => signed(value, kilograms)),
            ],
          };
        })}
      />
      <dl className="run-numbers" data-testid="impact-coverage">
        <div>
          <dt>Legs without a factor</dt>
          <dd>
            {all.gaps.no_factor} of {all.legs}
          </dd>
        </div>
        <div>
          <dt>Legs without a distance</dt>
          <dd>
            {all.gaps.no_distance} of {all.legs}
          </dd>
        </div>
        <div>
          <dt>Lost, gained, undecided</dt>
          <dd>
            {all.outcomes.lost}, {all.outcomes.gained}, {all.outcomes.unresolved} · not in the total
          </dd>
        </div>
      </dl>
      <p className="fact-note">
        A share of what the trains of a year emitted, by kilometres travelled. It does not say that
        a canceled train saves this much, or that a replacement emits more.
        {kind === "pilot" &&
          rail &&
          ` One average factor for all trains: a change here means longer or shorter ways, not other vehicles.`}
      </p>
    </>
  );
}

type Cell = { readonly value: number | undefined; readonly text: string };
const cell = (value: number | undefined, text: (value: number) => string): Cell => ({
  value,
  text: value === undefined ? "" : text(value),
});

type Row = {
  readonly place: Place;
  readonly note?: string | undefined;
  readonly cells: readonly Cell[];
};

type Order = { readonly column: number; readonly down: boolean };

/** Every origin with the numbers of the map. Unknown ones come last, however it is sorted. */
function ImpactTable({
  caption,
  first,
  columns,
  rows,
  selected,
  order: initial,
  onSelect,
}: {
  caption: string;
  first: string;
  columns: readonly string[];
  rows: readonly Row[];
  selected: string | null;
  order: Order;
  onSelect: (id: string) => void;
}) {
  const [order, setOrder] = useState(initial);
  const sorted = [...rows].sort((a, b) => {
    const names = a.place.name.localeCompare(b.place.name, "de-CH");
    if (order.column < 0) return order.down ? -names : names;
    const [x, y] = [a.cells[order.column]?.value, b.cells[order.column]?.value];
    if (x === undefined || y === undefined)
      return Number(x === undefined) - Number(y === undefined);
    return (order.down ? y - x : x - y) || names;
  });
  return (
    <table className="impact-table">
      <caption>{caption}</caption>
      <thead>
        <tr>
          {[first, ...columns].map((label, index) => {
            const column = index - 1;
            const active = order.column === column;
            return (
              <th
                key={label}
                scope="col"
                aria-sort={active ? (order.down ? "descending" : "ascending") : "none"}
              >
                <button
                  type="button"
                  onClick={() => {
                    setOrder({ column, down: active ? !order.down : column >= 0 });
                  }}
                >
                  {label}
                  <span aria-hidden="true">{active ? (order.down ? " ↓" : " ↑") : ""}</span>
                </button>
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {sorted.map(({ place, note, cells }) => (
          <tr key={place.id} data-selected={place.id === selected}>
            <th scope="row">
              <button
                type="button"
                aria-current={place.id === selected ? "true" : undefined}
                onClick={() => {
                  onSelect(place.id);
                }}
              >
                {place.name}
              </button>
              {note !== undefined && <span className="fact-note">{note}</span>}
            </th>
            {cells.map(({ value, text }, index) => (
              <td key={columns[index]}>
                {value === undefined ? (
                  <>
                    <span aria-hidden="true">–</span>
                    <span className="visually-hidden">Not available</span>
                  </>
                ) : (
                  text
                )}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const WORDS: Record<ImpactView, { better: string; worse: string; level: string }> = {
  reach: { better: "More in reach", worse: "Fewer in reach", level: "Station areas in reach" },
  travelers: { better: "Earlier", worse: "Later or lost", level: "Completed trips" },
  footprint: { better: "Less CO₂e", worse: "More CO₂e", level: "kg CO₂e" },
};

function Legend({
  view,
  mode,
  colors,
  chosen,
}: {
  view: ImpactView;
  mode: CompareMode;
  colors: Palette;
  chosen: boolean;
}) {
  const words = WORDS[view];
  const single = view === "reach" && chosen;
  const unit = (value: number) =>
    formatCount(
      view === "travelers" && mode === "difference"
        ? value / 60
        : view === "footprint"
          ? mode === "difference"
            ? value
            : value / 1000
          : value,
    );
  return (
    <div className="impact-legend" aria-label="Map legend" role="group">
      {mode === "difference" ? (
        single ? (
          <ul>
            <Mark color={colors.change[6]} text="−" label="Lost" />
            <Mark color={colors.change[0]} text="+" label="Gained" />
            <Mark color={colors.change[3]} text="" label="Reached in both runs" />
            <Mark color={colors.land} text="?" label="Unknown" dashed />
          </ul>
        ) : (
          <>
            <ol className="density-scale" aria-label={`From “${words.better}” to “${words.worse}”`}>
              {colors.change.map((color) => (
                <li key={color}>
                  <span style={{ background: color }} />
                </li>
              ))}
            </ol>
            <p className="impact-ends">
              <span>{words.better}</span>
              <span>None</span>
              <span>{words.worse}</span>
            </p>
            <p className="fact-note">
              Steps at {SCALES[view].change.map(unit).join(", ")}{" "}
              {view === "reach" ? "station areas" : view === "travelers" ? "minutes in sum" : "g"}.
              The number at each station says the same.
            </p>
          </>
        )
      ) : (
        <>
          <ol className="density-scale" aria-label={words.level}>
            {colors.density.map((color, index) => (
              <li key={color}>
                <span style={{ background: color }} />
                {single
                  ? ["", "", "≤60", "≤45", "≤30", "≤15"][index]
                  : index === 0
                    ? "0"
                    : unit(SCALES[view].level[index - 1] ?? 0)}
              </li>
            ))}
          </ol>
          <p className="fact-note">
            {single ? "Minutes from the requested departure." : `${words.level}.`} The same steps in
            both runs.
          </p>
        </>
      )}
      <p className="fact-note">
        {single
          ? "Stations out of reach in both runs are not drawn."
          : `A question mark means not known, which is not zero. Stations without a mark are outside the pilot${view === "reach" ? "" : " or have no sampled trips"}.`}
      </p>
    </div>
  );
}

function Mark({
  color,
  text,
  label,
  dashed = false,
}: {
  color: string;
  text: string;
  label: string;
  dashed?: boolean;
}) {
  return (
    <li>
      <span
        className="impact-mark"
        style={{ background: color }}
        data-dashed={dashed}
        aria-hidden="true"
      >
        <i>{text}</i>
      </span>
      {label}
    </li>
  );
}

function Method({ impact }: { impact: ImpactController }) {
  const { view, experiment, register, kind } = impact;
  if (!experiment) return null;
  const { profile, inventory } = experiment;
  return (
    <details>
      <summary>How this is calculated</summary>
      {view === "reach" ? (
        <ul className="impact-method">
          <li>
            Potential access: searches for everybody who might leave at this minute. They belong to
            no trip and change none.
          </li>
          <li>
            {profile.label}. {profile.access}. This is access from the station, not from the homes
            around it.
          </li>
          <li>
            Time runs from the requested departure and includes the wait. Changing trains takes at
            least {profile.minTransferSeconds / 60} minutes, as often as it helps. Buses, trams and
            boats are left out.
          </li>
          {inventory && (
            <li>
              {formatCount(inventory.count)} destinations. {inventory.rule} The origin itself does
              not count.
            </li>
          )}
          <li>
            Every train of the country within {profile.horizonSeconds / 3600} hours is looked at, so
            “out of reach” is known, not guessed.
          </li>
        </ul>
      ) : view === "travelers" ? (
        <ul className="impact-method">
          <li>Realized travel: the plans of the synthetic residents that both runs accepted.</li>
          <li>
            Origin, mode and hour come from the baseline. Nobody changes groups because of the
            scenario.
          </li>
          <li>
            Median and p95 are nearest-rank values of completed pairs, with zeros and early
            arrivals.
          </li>
          <li>Fewer than {SMALL_COHORT} completed pairs are marked as a small sample.</li>
        </ul>
      ) : (
        register.state === "ready" && (
          <ul className="impact-method">
            <li>
              {register.data.boundary.label}. Counts: {register.data.boundary.includes.join(", ")}.
              {register.data.boundary.excludes.length > 0 &&
                ` Leaves out: ${register.data.boundary.excludes.join("; ")}.`}
            </li>
            {register.data.factors.map((factor) => (
              <li key={factor.id}>
                <strong>
                  {factor.gramsPerKm.toFixed(2)} {factor.unit}
                </strong>{" "}
                ({modeName(factor.mode).toLowerCase()}, {factor.referenceYear}).{" "}
                {factor.inputs.length > 0 &&
                  `${factor.inputs.map(({ value, unit }) => `${value.toLocaleString("en-CH")} ${unit}`).join(" ÷ ")}. `}
                {factor.occupancy}. <a href={factor.sourceUrl}>{factor.publisher}</a>,{" "}
                <a href={factor.licenseUrl}>terms</a>.
              </li>
            ))}
            {kind === "pilot" && (
              <li>
                Distances are measured along the checked path of each train. A leg without one has
                no number, and its pair is not in the total.
              </li>
            )}
          </ul>
        )
      )}
    </details>
  );
}

function download(file: { name: string; text: string } | null, type: string): void {
  if (!file) return;
  const url = URL.createObjectURL(new Blob([file.text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 500);
}
