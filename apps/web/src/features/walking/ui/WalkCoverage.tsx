import { WALK_STATUSES } from "../../../domain/contracts";
import type { Atlas } from "../../../domain/atlas";
import { formatCount } from "../../../domain/format";
import type { Walks } from "../model";
import { formatDistance } from "./labels";
import { useWalks } from "./useWalks";

const HEADINGS = ["On foot", "Too far", "Too short", "No place"];

/** Where walks are known, how many trips have one, and by which rules. */
export function WalkCoverage({ walks, atlas }: { walks: Walks; atlas: Atlas | null }) {
  const manifest = useWalks(walks, (view) => view.manifest);
  if (!manifest) return null;
  const name = (number: number) => atlas?.get(`municipality:${number}`)?.name ?? String(number);
  return (
    <article>
      <h3>Walks</h3>
      <p>
        The map shows mapped streets and paths everywhere. A checked walking network exists only in
        the communes below. There, some trips that stay inside the commune get a way along it.
      </p>
      <div className="table-scroll coverage-table">
        <table>
          <caption>Trip records inside the commune, by outcome</caption>
          <thead>
            <tr>
              <th scope="col">Commune</th>
              {WALK_STATUSES.map((status, index) => (
                <th key={status} scope="col">
                  {HEADINGS[index]}
                </th>
              ))}
              <th scope="col">Median way</th>
              <th scope="col">Network</th>
            </tr>
          </thead>
          <tbody>
            {manifest.regions.map((region) => (
              <tr key={region.number}>
                <th scope="row">
                  {name(region.number)}
                  <span className="fact-note">
                    {formatCount(region.walkingRecords)} of {formatCount(region.residentRecords)}{" "}
                    records walk
                  </span>
                </th>
                {region.byStatus.map((count, index) => (
                  <td key={WALK_STATUSES[index]}>{formatCount(count)}</td>
                ))}
                <td>{formatDistance(region.distanceM[1])}</td>
                <td>{formatCount(region.network.lengthKm)} km</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul>
        {manifest.rules.map((rule) => (
          <li key={rule}>{rule}</li>
        ))}
      </ul>
      <details>
        <summary>{manifest.assumptions.length} chosen numbers for walks</summary>
        <dl className="assumptions">
          {manifest.assumptions.map(({ id, value, note }) => (
            <div key={id}>
              <dt>{value}</dt>
              <dd>{note}</dd>
            </div>
          ))}
        </dl>
      </details>
      <p className="source">
        Network from swissTLM3D {manifest.networkVersion}, walking rules {manifest.profileVersion},
        population build {manifest.populationBuildId}.
      </p>
    </article>
  );
}
