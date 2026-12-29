import { useEffect, useRef } from "react";
import { ROAD_STATUSES, type Catalog, type RoadManifest } from "../../../domain/contracts";
import { capitalise, formatCount, formatDate, formatMeasure } from "../../../domain/format";
import type { Roads } from "../model";
import { durationText, kilometres, STATUS_TEXT } from "./labels";
import { useRoads } from "./useRoads";

type Props = {
  roads: Roads;
  catalog: Catalog | null;
  region: string;
  open: boolean;
  onClose: () => void;
};

/** How the simulated cars are made, who drives and who does not, and what this cannot say. */
export function RoadsDialog({ roads, catalog, region, open, onClose }: Props) {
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
            <Explanation manifest={manifest} catalog={catalog} region={region} />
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

function Explanation(props: { manifest: RoadManifest; catalog: Catalog | null; region: string }) {
  const { manifest, catalog, region } = props;
  const { network, comparison } = manifest;
  return (
    <>
      <p>
        Roads, junctions and rules are mapped. Everything that moves on them is made up: a part of
        the fictional residents of {region} drives the tours their plan already has. This shows how
        trips use roads. It says nothing about real traffic.
      </p>
      <dl className="model-numbers">
        <div>
          <dt>Simulated cars</dt>
          <dd>{formatCount(manifest.cars)}</dd>
        </div>
        <div>
          <dt>Drives on a weekday</dt>
          <dd>{formatCount(manifest.journeys)}</dd>
        </div>
        <div>
          <dt>Distance</dt>
          <dd>{formatMeasure(manifest.vehicleKm)} km</dd>
        </div>
      </dl>
      <article>
        <h3>Who drives, and who does not</h3>
        <p>
          All {formatCount(manifest.trips)} trips of the {formatCount(manifest.residentRecords)}{" "}
          fictional residents of {region}. Each has exactly one outcome. The share of drives follows
          from the rules below. It is not the share of people who drive.
        </p>
        <div className="table-scroll coverage-table">
          <table>
            <caption>Trip records by outcome</caption>
            <thead>
              <tr>
                <th scope="col">Outcome</th>
                <th scope="col">Trips</th>
              </tr>
            </thead>
            <tbody>
              {ROAD_STATUSES.map((status, index) => (
                <tr key={status}>
                  <th scope="row">
                    {capitalise(STATUS_TEXT[status])}
                    {manifest.unresolved.includes(status) && (
                      <span className="fact-note">Wanted a car, got no route</span>
                    )}
                  </th>
                  <td>{formatCount(manifest.byStatus[index] ?? 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          Half of the drives are longer than {kilometres(manifest.distanceM[1])} and{" "}
          {durationText(manifest.driveS[1] * 1000)}. In the middle, cars arrive{" "}
          {durationText(manifest.waitS[1] * 1000)} before the plan and wait.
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
          {formatCount(network.lengthKm)} km of roads in and around {region}, up to{" "}
          {formatMeasure(manifest.bufferM / 1000)} km beyond it.{" "}
          {percent(network.connectedShareBuiltUp)} of the streets among buildings can be reached
          from everywhere and left again. {percent(network.limitShare)} of the length has a mapped
          speed limit; for the rest the kind of road decides. {formatCount(network.blockingPoints)}{" "}
          bollards, gates and other barriers close a road.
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
      {comparison && (
        <article>
          <h3>The run with a limit</h3>
          <p>
            The same {formatCount(comparison.journeys)} drives with the same departures and roads.
            Only the exits of {comparison.name} let through at most{" "}
            {formatCount(comparison.vehiclesPerHour)} simulated cars an hour each. Whoever comes too
            early waits in line, first come, first served. The number is made up. It is far below
            what a real road carries, because one record stands for one car here.
          </p>
          <p>
            {formatCount(comparison.journeysWaiting)} of {formatCount(comparison.journeysThrough)}{" "}
            drives through {comparison.name} wait, {durationText(comparison.totalWaitS * 1000)}{" "}
            altogether. Nobody arrives after the plan, so residents are in the same place in both
            runs. How long a queue is and which roads it would block is not modelled.
          </p>
        </article>
      )}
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

const percent = (share: number): string => `${formatMeasure(share * 100)}%`;
