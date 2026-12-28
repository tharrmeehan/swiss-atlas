import { useEffect, useRef } from "react";
import type { Catalog, Dataset } from "../../domain/contracts";
import type { Playback } from "../mobility/playback";
import { Coverage } from "../mobility/ui/Coverage";
import { formatCount, formatDate } from "../../domain/format";

type Props = {
  playback: Playback;
  open: boolean;
  catalog: Catalog | null;
  error: string | null;
  onRetry: () => void;
  onClose: () => void;
};

export function SourcesDialog({ playback, open, catalog, error, onRetry, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      className="sources"
      aria-labelledby="sources-title"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialog.current) onClose();
      }}
    >
      <div className="sources-content">
        <header>
          <h2 id="sources-title">Data and sources</h2>
          <button type="button" className="icon-button" onClick={onClose}>
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="m5 5 10 10M15 5 5 15" className="stroke" />
            </svg>
            <span className="visually-hidden">Close sources</span>
          </button>
        </header>
        <p>
          Swiss Atlas is an independent project. It shows fixed snapshots of open data. Vehicles
          move as the official timetable plans them: their positions are calculated, not measured,
          and there are no delays, cancellations or passenger numbers.
        </p>
        {open && <Coverage playback={playback} />}
        {error !== null && (
          <div role="alert">
            <p>The source list could not be loaded.</p>
            <button type="button" className="text-button" onClick={onRetry}>
              Load sources again
            </button>
          </div>
        )}
        {catalog?.datasets.map((dataset) => (
          <DatasetEntry key={dataset.id} dataset={dataset} catalog={catalog} />
        ))}
        <article>
          <h3>
            <a href="https://www.swisstopo.admin.ch/en/height-model-swissalti3d">Terrain relief</a>
          </h3>
          <p>
            Not part of the atlas data. When you switch the layer on, your browser loads shaded
            relief images of the swissALTI3D height model directly from the{" "}
            <a href="https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices">
              free map service of swisstopo
            </a>
            , in its current edition.
          </p>
        </article>
      </div>
    </dialog>
  );
}

function DatasetEntry({ dataset, catalog }: { dataset: Dataset; catalog: Catalog }) {
  const used = catalog.layers.filter((layer) => layer.datasetIds.includes(dataset.id));
  return (
    <article>
      <h3>
        <a href={dataset.sourceUrl}>{dataset.title}</a>
      </h3>
      <dl>
        <div>
          <dt>Publisher</dt>
          <dd>{dataset.publisher}</dd>
        </div>
        <div>
          <dt>Reference date</dt>
          <dd>{formatDate(dataset.referenceDate)}</dd>
        </div>
        <div>
          <dt>Retrieved</dt>
          <dd>{formatDate(dataset.retrievedAt)}</dd>
        </div>
        <div>
          <dt>Licence</dt>
          <dd>
            <a href={dataset.licenseUrl}>{dataset.license}</a>
          </dd>
        </div>
        <div>
          <dt>Covers</dt>
          <dd>{dataset.coverage}</dd>
        </div>
      </dl>
      <details>
        <summary>Method and limits</summary>
        <ul>
          {dataset.limitations.map((limitation) => (
            <li key={limitation}>{limitation}</li>
          ))}
        </ul>
        {used.length > 0 && (
          <ul>
            {used.map((layer) => (
              <li key={layer.id}>
                Layer “{layer.id.replaceAll("_", " ")}”, {formatCount(layer.featureCount)} features:{" "}
                {layer.transformations.join(". ")}.
              </li>
            ))}
          </ul>
        )}
      </details>
    </article>
  );
}
