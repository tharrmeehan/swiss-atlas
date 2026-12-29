import type { Catalog, TransitLine } from "../../../domain/contracts";
import { formatDate } from "../../../domain/format";
import type { Paint } from "../encoding";
import { GAP_REASON } from "./colorLabels";

type Props = { line: TransitLine; paint: Paint; catalog: Catalog | null };

/** The published colours of a line with their source, or why there are none. */
export function LineColorFacts({ line, paint, catalog }: Props) {
  const { color, gap } = line;
  if (!color) {
    return (
      <dd>
        Not published
        <span className="fact-note">{gap && GAP_REASON[gap]}</span>
      </dd>
    );
  }
  const dataset = catalog?.datasets.find(({ id }) => id === color.datasetId);
  const adapted = !paint.missing && paint.fill === color.background && paint.text !== color.text;
  return (
    <dd>
      <span className="hex-values">
        <Hex value={color.background} name="Background" />
        {color.text !== undefined && <Hex value={color.text} name="Text" />}
        {color.border !== undefined && <Hex value={color.border} name="Edge" />}
      </span>
      <span className="fact-note">
        {color.authority === "official" ? "Official" : "Collected by volunteers, not official"}
        {color.scope === "shared" && ", shared by many lines"}
        {dataset && (
          <>
            . <a href={dataset.sourceUrl}>{dataset.publisher}</a>, as of{" "}
            {formatDate(dataset.referenceDate)}
          </>
        )}
        .
      </span>
      {adapted && (
        <span className="fact-note">
          {color.text === undefined
            ? "The colour of the text is not published and was chosen here."
            : "Shown with another text colour, because the published one is hard to read."}
        </span>
      )}
    </dd>
  );
}

function Hex({ value, name }: { value: string; name: string }) {
  return (
    <span className="hex-value">
      <span className="color-key" style={{ background: value }} />
      <span className="visually-hidden">{name} </span>
      <code title={name}>{value}</code>
    </span>
  );
}
