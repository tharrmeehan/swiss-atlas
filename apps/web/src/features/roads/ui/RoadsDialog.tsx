import { useEffect, useRef } from "react";
import type { Catalog, RoadManifest } from "../../../domain/contracts";
import { capitalise, formatCount, formatDate, formatMeasure } from "../../../domain/format";
import type { Roads } from "../model";
import { durationText, kilometres, percent } from "./labels";
import { useRoads } from "./useRoads";

type Props = {
  roads: Roads;
  catalog: Catalog | null;
  open: boolean;
  onClose: () => void;
};

/** How the simulated cars are made, who drives and who does not, and what this cannot say. */
export function RoadsDialog({ roads, catalog, open, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const manifest = useRoads(roads, (view) => view.manifest);
  useEffect(() => {
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open]);
  return (
    <dialog
      ref={dialog}
      className="sources"
      aria-labelledby="roads-title"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialog.current) onClose();
      }}
    >
      <div className="sources-content">
        <header>
          <h2 id="roads-title">How the cars are made</h2>
          <button type="button" className="icon-button" onClick={onClose}>
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="m5 5 10 10M15 5 5 15" className="stroke" />
            </svg>
            <span className="visually-hidden">Close explanation</span>
          </button>
        </header>
        {open &&
          (manifest ? (
            <Explanation manifest={manifest} catalog={catalog} />
          ) : (
            <p role="status">The drives are not loaded yet.</p>
          ))}
      </div>
    </dialog>
  );
}

const RULES: Record<string, string> = {
  applied: "applied",
  incomplete: "incomplete, not used",
  not_for_cars: "only for other vehicles",
  over_a_connecting_way: "of the applied ones, over a connecting road",
  taken_as_permanent: "of the applied ones, limited to hours but taken as permanent",
  without_effect: "without effect, because the movement is closed anyway",
};

const AGES = ["0–14", "15–24", "25–34", "35–44", "45–54", "55–64", "65–74", "75–84", "85+"];
const REGIONS = [
  "Lake Geneva",
  "Espace Mittelland",
  "Northwestern Switzerland",
  "Zurich",
  "Eastern Switzerland",
  "Central Switzerland",
  "Ticino",
];

function groupLabel({ group, label }: RoadManifest["fit"][number]): string {
  if (group === "age") return `Aged ${AGES[Number(label)] ?? label}`;
  if (group === "region") return REGIONS[Number(label) - 1] ?? label;
  if (group === "commune") return `${capitalise(label)} communes`;
  return capitalise(label);
}

function Explanation({ manifest, catalog }: { manifest: RoadManifest; catalog: Catalog | null }) {
  const { network, comparison, jams } = manifest;
  const stations = manifest.stations.toSorted((a, b) => b.counted - a.counted);
  return (
    <>
      <p>
        Roads, junctions and rules are mapped. Everything that moves on them is made up: fictional
        residents drive the tours their day already has, one car for each car. No car was tracked
        and none was counted.
      </p>
      <dl className="model-numbers">
        <div>
          <dt>Drives on a weekday</dt>
          <dd>{formatCount(manifest.drives)}</dd>
        </div>
        <div>
          <dt>Cars that are driven</dt>
          <dd>{formatCount(manifest.carsDriven)}</dd>
        </div>
        <div>
          <dt>Distance</dt>
          <dd>{formatCount(Math.round(manifest.vehicleKm / 1e6))} million km</dd>
        </div>
      </dl>
      <article>
        <h3>Who drives</h3>
        <p>
          {formatCount(manifest.drivers)} of {formatCount(manifest.residents)} residents drive. The
          mobility survey says how often people take the car, by purpose, age, region and kind of
          commune. The model is fitted to these numbers, so they agree by design. What it adds is
          who, when and where.
        </p>
        <div className="table-scroll coverage-table">
          <table>
            <caption>Drives on a weekday</caption>
            <thead>
              <tr>
                <th scope="col">Group</th>
                <th scope="col">Model</th>
                <th scope="col">Survey</th>
              </tr>
            </thead>
            <tbody>
              {manifest.fit.map((row) => (
                <tr key={`${row.group}/${row.label}`}>
                  <th scope="row">{groupLabel(row)}</th>
                  <td>{formatCount(row.model)}</td>
                  <td>{formatCount(row.reference)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          {formatCount(manifest.cars)} private cars are spread over the households of the communes
          they are registered in. {percent(manifest.householdsWithACar)} of the households get one,{" "}
          {percent(manifest.householdsWithTwoCars)} two or more. Half of the drives are longer than{" "}
          {kilometres(manifest.distanceM[1])} and {durationText(manifest.driveS[1] * 1000)}.
        </p>
      </article>
      <article>
        <h3>Compared with real counts</h3>
        <p>
          The Federal Roads Office counts cars at {formatCount(comparison.published)} places.{" "}
          {formatCount(comparison.stations)} of them could be matched with a road. Together, the
          model has {percent(comparison.totalRatio)} of the cars counted there on a weekday, and
          half of the stations lie between {percent(comparison.ratio25)} and{" "}
          {percent(comparison.ratio75)}. The counts were not used to correct anything. Most of what
          is missing is not in the model: foreign cars, through traffic, vans and taxis. At the
          borders and in the Alps that is nearly everything.
        </p>
        <details>
          <summary>All {stations.length} stations</summary>
          <div className="table-scroll coverage-table">
            <table>
              <caption>Cars on a weekday in both directions, without lorries</caption>
              <thead>
                <tr>
                  <th scope="col">Station</th>
                  <th scope="col">Model</th>
                  <th scope="col">Counted</th>
                </tr>
              </thead>
              <tbody>
                {stations.map(({ number, name, road, modelled, counted }) => (
                  <tr key={number}>
                    <th scope="row">
                      {name}
                      <span className="fact-note">{road}</span>
                    </th>
                    <td>{formatCount(modelled)}</td>
                    <td>{formatCount(counted)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </article>
      <article>
        <h3>Jams</h3>
        <p>
          The day was simulated {jams.rounds} times. After each day, some drivers looked for a
          quicker way around the jams they had met. On the last day, cars drive{" "}
          {formatCount(Math.round(jams.drivingH))} hours and wait{" "}
          {formatCount(Math.round(jams.waitingH))} hours behind others.{" "}
          {percent(jams.drivesWaiting)} of the drives lose a minute or more, and{" "}
          {percent(jams.late)} arrive later than planned.
        </p>
        <p>
          How many cars a road lets through is a planning value for its kind and lanes. Waiting cars
          take no room, so a jam never blocks the roads behind it. The model shows where queues are
          likely, not how long they really are.
        </p>
      </article>
      <article>
        <h3>Rules</h3>
        <ul>
          {manifest.rules.map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </ul>
        <details>
          <summary>{manifest.assumptions.length} chosen numbers for cars</summary>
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
        <h3>The road network</h3>
        <p>
          {formatCount(network.lengthKm)} km of roads. {percent(network.connectedShareBuiltUp)} of
          the streets among buildings can be reached from everywhere and left again.{" "}
          {percent(network.limitShare)} of the length has a mapped speed limit; for the rest the
          kind of road decides. {formatCount(network.blockingPoints)} bollards, gates and other
          barriers close a road.
        </p>
        <p>Left out:</p>
        <ul>
          {network.excluded.map(({ reason, lengthKm }) => (
            <li key={reason}>
              {capitalise(reason)}: {formatMeasure(lengthKm)} km
            </li>
          ))}
        </ul>
        <p>Turn restrictions:</p>
        <ul>
          {Object.entries(network.turnRules).map(([outcome, count]) => (
            <li key={outcome}>
              {formatCount(count)} {RULES[outcome] ?? outcome}
            </li>
          ))}
        </ul>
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
                  {formatDate(dataset.referenceDate)}. <a href={dataset.licenseUrl}>Licence</a>
                </li>
              )
            );
          })}
        </ul>
        <p className="source">
          Build {manifest.buildId}, population {manifest.populationBuildId}, road rules{" "}
          {manifest.profileVersion}, scenario {manifest.scenarioVersion}, network{" "}
          {manifest.networkDigest}, seed {manifest.seed}.
        </p>
      </article>
    </>
  );
}
