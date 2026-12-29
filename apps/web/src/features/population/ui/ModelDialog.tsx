import { useEffect, useRef, type ReactNode } from "react";
import type {
  Catalog,
  PopulationManifest,
  PopulationMeasure,
  PopulationProfile,
} from "../../../domain/contracts";
import { formatCount, formatDate } from "../../../domain/format";
import type { Population } from "../model";
import { usePopulation } from "./usePopulation";

type Props = {
  population: Population;
  catalog: Catalog | null;
  open: boolean;
  onClose: () => void;
  /** Where walks are known, and how they are made. */
  walks?: ReactNode;
};

/** How the population is made, how well it fits, and what it cannot say. */
export function ModelDialog({ population, catalog, open, onClose, walks }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const manifest = usePopulation(population, (view) => view.manifest);
  useEffect(() => {
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open]);
  return (
    <dialog
      ref={dialog}
      className="sources"
      aria-labelledby="model-title"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialog.current) onClose();
      }}
    >
      <div className="sources-content">
        <header>
          <h2 id="model-title">How the population is made</h2>
          <button type="button" className="icon-button" onClick={onClose}>
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="m5 5 10 10M15 5 5 15" className="stroke" />
            </svg>
            <span className="visually-hidden">Close explanation</span>
          </button>
        </header>
        {open &&
          (manifest ? (
            <Explanation manifest={manifest} catalog={catalog} walks={walks} />
          ) : (
            <p role="status">The population is not loaded yet.</p>
          ))}
      </div>
    </dialog>
  );
}

function Explanation({
  manifest,
  catalog,
  walks,
}: {
  manifest: PopulationManifest;
  catalog: Catalog | null;
  walks: ReactNode;
}) {
  const missing = manifest.officialResidents - manifest.residentsInPrivateHouseholds;
  const weekday = manifest.profiles.find(({ id }) => id === "weekday");
  const inGroup = (group: PopulationMeasure["group"]) =>
    manifest.measures.filter((measure) => measure.group === group);
  return (
    <>
      <p>
        Nobody in this layer is real. A computer invents households and gives their members a
        plausible weekday, so that the totals match what the Federal Statistical Office publishes.
        The result shows a typical daily rhythm. It does not show where people are today.
      </p>
      <dl className="model-numbers">
        <div>
          <dt>Fictional residents</dt>
          <dd>{formatCount(manifest.residentRecords)}</dd>
        </div>
        <div>
          <dt>in fictional households</dt>
          <dd>{formatCount(manifest.householdRecords)}</dd>
        </div>
        <div>
          <dt>standing for residents</dt>
          <dd>{formatCount(manifest.weightedResidents)}</dd>
        </div>
      </dl>
      <p>
        {manifest.profile === "fixture" && (
          <strong>Test extract: both Appenzell cantons only. </strong>
        )}
        Official residents on {formatDate(manifest.populationDate)}:{" "}
        {formatCount(manifest.officialResidents)}. The {formatCount(missing)} people outside private
        households are not modelled.
      </p>
      <p>
        The sample represents about {formatCount(manifest.weightedHouseholds)} households. Its{" "}
        {formatCount(manifest.tripRecords)} trip records represent about{" "}
        {formatCount(manifest.weightedTrips)} weekday trips. A return counts separately.
      </p>

      <article>
        <h3>Steps</h3>
        <ol className="model-steps">
          <li>
            <strong>Households.</strong> Every commune gets households of the published sizes. Ages
            come from the commune, the mix of ages within a household from the whole country.
          </li>
          <li>
            <strong>Roles.</strong> Work and education follow the structural survey, by canton and
            age.
          </li>
          <li>
            <strong>Destinations.</strong> Workplaces follow the published commuter matrix between
            communes. Where it hides a small route, the commune of work stays unnamed. For errands,
            leisure and higher education there is no such table: a distance model chooses communes
            with many service jobs nearby.
          </li>
          <li>
            <strong>The day.</strong> Times follow the hours in which people told the mobility
            survey that they were on the move. Numbers of trips follow the same survey.
          </li>
        </ol>
      </article>

      <article>
        <h3>Does it fit?</h3>
        <p>
          Fit measures agreement with inputs, not predictive accuracy. The model uses 2 for
          suppressed cells and scales survey rates by canton. National age and household references
          are published totals; test extract margins use estimates for hidden cells. Comparisons use
          other figures, sometimes from the same survey. Mobility survey comparisons cover ages 6
          and over. Small samples make local results less certain.
        </p>
        <MeasureTable title="Fitted to these figures" measures={inGroup("fitted")} />
        <MeasureTable
          title="Compared with these figures, not fitted"
          measures={inGroup("compared")}
        />
        <MeasureTable title="Calculated from the model" measures={inGroup("derived")} />
        {weekday && <ProfileChart profile={weekday} />}
      </article>

      {walks}

      <article>
        <h3>What it leaves out</h3>
        <ul>
          {manifest.rules.map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </ul>
        <details>
          <summary>{manifest.assumptions.length} chosen numbers</summary>
          <p>No source gives these. They were chosen by hand.</p>
          <dl className="assumptions">
            {manifest.assumptions.map(({ id, value, note }) => (
              <div key={id}>
                <dt>{value}</dt>
                <dd>{note}</dd>
              </div>
            ))}
          </dl>
        </details>
      </article>

      <article>
        <h3>Sources</h3>
        <ul>
          {manifest.datasetIds.map((id) => {
            const dataset = catalog?.datasets.find((candidate) => candidate.id === id);
            return (
              dataset && (
                <li key={id}>
                  <a href={dataset.sourceUrl}>{dataset.title}</a>, {dataset.publisher}, as of{" "}
                  {formatDate(dataset.referenceDate)}
                </li>
              )
            );
          })}
        </ul>
        <p className="source">
          Population model {manifest.modelVersion}, build {manifest.buildId}, seed {manifest.seed}.
          Communes as of {manifest.geographyVersion}.
        </p>
      </article>
    </>
  );
}

const oneDecimal = new Intl.NumberFormat("en-CH", { maximumFractionDigits: 1 });
const twoDecimals = new Intl.NumberFormat("en-CH", { maximumFractionDigits: 2 });

function formatMeasured({ unit }: PopulationMeasure, value: number): string {
  switch (unit) {
    case "people":
    case "households":
      return formatCount(value);
    case "percent":
      return `${oneDecimal.format(value)}%`;
    case "km":
      return `${oneDecimal.format(value)} km`;
    case "trips":
      return twoDecimals.format(value);
  }
}

function MeasureTable({ title, measures }: { title: string; measures: PopulationMeasure[] }) {
  if (measures.length === 0) return null;
  return (
    <div className="table-scroll coverage-table">
      <table>
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope="col">Figure</th>
            <th scope="col">Reference</th>
            <th scope="col">Model</th>
            <th scope="col">Difference</th>
          </tr>
        </thead>
        <tbody>
          {measures.map((measure) => (
            <tr key={measure.id}>
              <th scope="row">
                {measure.label}
                {measure.note !== null && <span className="fact-note">{measure.note}</span>}
              </th>
              <td>
                {measure.reference === null ? "–" : formatMeasured(measure, measure.reference)}
              </td>
              <td>{formatMeasured(measure, measure.model)}</td>
              <td>
                {measure.reference === null
                  ? "–"
                  : measure.unit === "percent"
                    ? `${twoDecimals.format(measure.model - measure.reference)} pp`
                    : formatMeasured(measure, measure.model - measure.reference)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ProfileChart({ profile }: { profile: PopulationProfile }) {
  const highest = Math.ceil(Math.max(...profile.model, ...profile.reference) / 10) * 10;
  const y = (value: number) => 130 - (value / highest) * 120;
  const line = (values: number[]) =>
    values.map((value, hour) => `${30 + (hour + 0.5) * 23} ${y(value)}`).join("L");
  return (
    <figure className="profile">
      <figcaption>
        Percent of residents aged 6 and over on the move at least briefly in each hour of a weekday.
        Bars: mobility survey 2021. Line: model.
      </figcaption>
      <svg viewBox="0 0 590 152" role="img" aria-label="Survey and model by hour of the day">
        {[0, highest / 2, highest].map((value) => (
          <g key={value}>
            <path d={`M30 ${y(value)}H586`} className="grid" />
            <text x="25" y={y(value) + 4} textAnchor="end">
              {value}
            </text>
          </g>
        ))}
        {profile.reference.map((value, hour) => (
          <rect
            key={hour}
            x={30 + hour * 23 + 3}
            width="17"
            y={y(value)}
            height={130 - y(value)}
            className="survey"
          />
        ))}
        <path d={`M${line(profile.model)}`} className="model" />
        {[0, 6, 12, 18].map((hour) => (
          <text key={hour} x={30 + hour * 23} y="147">
            {String(hour).padStart(2, "0")}:00
          </text>
        ))}
      </svg>
    </figure>
  );
}
