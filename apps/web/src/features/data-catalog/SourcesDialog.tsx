import { useEffect, useRef } from "react";
import type { Catalog, Dataset } from "../../domain/contracts";
import type { Theme } from "../map/palette";
import type { LineColors } from "../mobility/data/colors";
import type { Playback } from "../mobility/playback";
import { ColorCatalog } from "../mobility/ui/ColorCatalog";
import { Coverage } from "../mobility/ui/Coverage";
import { formatCount, formatDate } from "../../domain/format";

type Props = {
  playback: Playback;
  lines: LineColors | null;
  theme: Theme;
  open: boolean;
  /** Open at the colours of the lines. */
  atColors: boolean;
  catalog: Catalog | null;
  error: string | null;
  onRetry: () => void;
  onClose: () => void;
};

export function SourcesDialog(props: Props) {
  const { playback, lines, theme, open, atColors, catalog, error, onRetry, onClose } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const colors = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
    if (!open || !atColors) return;
    // Opening a dialog moves the focus to its first button, so this has to come afterwards.
    colors.current?.scrollIntoView({ block: "start" });
    colors.current?.focus({ preventScroll: true });
  }, [open, atColors]);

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
          and there are no delays, cancellations or passenger numbers. The Population view uses
          aggregate statistics to create fictional households. Their trips are estimates,
          independent of the timetable. In a few communes, some of these trips follow streets as
          walks; no real person was observed. The Roads view lets a part of them drive simulated
          cars in one region. They are neither counted nor tracked, and there is no traffic data.
        </p>
        {open && <Coverage playback={playback} />}
        {open && lines && <ColorCatalog {...{ lines, catalog, theme }} headingRef={colors} />}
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
        <article>
          <h3>
            <a href="https://www.swisstopo.admin.ch/en/landscape-model-swissbuildings3d-3-0-beta">
              3D buildings
            </a>
          </h3>
          <p>
            Not part of the atlas data. When you switch the layer on and zoom in, your browser loads
            building models and the height of the ground around the map directly from swisstopo,
            which thereby learns which part of the country you look at. They come from
            swissBUILDINGS3D 3.0 Beta and, where that is not finished, from version 2.0, in the
            edition swisstopo currently publishes. Source: swisstopo,{" "}
            <a href="https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices">
              free use, name the source
            </a>
            .
          </p>
          <details>
            <summary>Method and limits</summary>
            <ul>
              <li>
                Roofs and walls are as published. The colours are not: they only show the form.
              </li>
              <li>
                The map is flat. Each building is lowered by the height of the ground at its centre,
                so heights between neighbours on a slope are not shown. This is calculated here.
              </li>
              <li>
                New, demolished and very small buildings can be missing or out of date. An empty
                place means that no model is published there, not that nobody lives there.
              </li>
              <li>
                Buildings are only scenery. They do not change residents, trips, cars, scenarios or
                emissions.
              </li>
            </ul>
          </details>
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
