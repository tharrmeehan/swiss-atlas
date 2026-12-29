import { useMemo, useState, type Ref } from "react";
import {
  TRANSIT_MODES,
  type Catalog,
  type TransitLine,
  type TransitMode,
} from "../../../domain/contracts";
import { formatCount, formatDate } from "../../../domain/format";
import { GROUP_NAME, SERVICE_GROUPS, serviceGroup } from "../categories";
import type { LineColors } from "../data/colors";
import { Encoding } from "../encoding";
import type { Theme } from "../../map/palette";
import { normalise } from "../../search/search";
import { STATUS_NAME, statusOf, tripShares, type ColorStatus } from "./colorLabels";
import { LineBadge } from "./LineBadge";
import { LineColorFacts } from "./LineColorFacts";
import { MODE_NAME } from "./labels";

const PAGE = 30;
const STATUSES: readonly ColorStatus[] = ["official", "community", "none"];

type Props = {
  lines: LineColors;
  catalog: Catalog | null;
  theme: Theme;
  headingRef: Ref<HTMLHeadingElement>;
};

/** Every line of the timetable with its published colour, or the reason why it has none. */
export function ColorCatalog({ lines, catalog, theme, headingRef }: Props) {
  const { registry } = lines;
  // Always the published colours, whatever the map shows at the moment.
  const encoding = useMemo(() => new Encoding("line", lines, theme), [lines, theme]);
  const [text, setText] = useState("");
  const [status, setStatus] = useState<ColorStatus | "">("");
  const [mode, setMode] = useState<TransitMode | "">("");
  const [group, setGroup] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const found = useMemo(() => {
    const words = normalise(text).split(" ").filter(Boolean);
    return registry.lines
      .filter(
        (line) =>
          (status === "" || statusOf(line) === status) &&
          (mode === "" || line.mode === mode) &&
          (group === "" || serviceGroup(line.category) === group) &&
          // The first word may be the exact name of a line. "1" should not mean 101.
          words.every(
            (word) => normalise(line.label) === word || normalise(line.agency).includes(word),
          ),
      )
      .sort((a, b) => a.label.localeCompare(b.label, "de", { numeric: true }));
  }, [registry, text, status, mode, group]);
  const reset =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setLimit(PAGE);
    };

  return (
    <section className="coverage color-catalog" aria-labelledby="line-colours">
      <h3 id="line-colours" ref={headingRef} tabIndex={-1}>
        Line colours
      </h3>
      <CoverageTable lines={lines} catalog={catalog} />
      <div className="catalog-filters">
        <label>
          Line or operator
          <input
            type="search"
            value={text}
            placeholder="S9, or 4 Zürich"
            onChange={(event) => {
              reset(setText)(event.target.value);
            }}
          />
        </label>
        <Filter
          label="Colour"
          value={status}
          options={STATUSES.map((value) => [value, STATUS_NAME[value]])}
          onChange={(value) => {
            reset(setStatus)(STATUSES.find((known) => known === value) ?? "");
          }}
        />
        <Filter
          label="Transport"
          value={mode}
          options={TRANSIT_MODES.map((value) => [value, MODE_NAME[value].many])}
          onChange={(value) => {
            reset(setMode)(TRANSIT_MODES.find((known) => known === value) ?? "");
          }}
        />
        <Filter
          label="Category"
          value={group}
          options={SERVICE_GROUPS.map((value) => [value, GROUP_NAME[value]])}
          onChange={reset(setGroup)}
        />
      </div>
      <p role="status">
        {formatCount(found.length)} of {formatCount(registry.lines.length)} lines
      </p>
      <ul className="line-list">
        {found.slice(0, limit).map((line) => (
          <LineRow key={line.id} {...{ line, encoding, catalog }} />
        ))}
      </ul>
      {found.length > limit && (
        <button
          type="button"
          className="text-button"
          onClick={() => {
            setLimit(limit + PAGE);
          }}
        >
          Show {Math.min(PAGE, found.length - limit)} more lines
        </button>
      )}
    </section>
  );
}

function LineRow(props: { line: TransitLine; encoding: Encoding; catalog: Catalog | null }) {
  const { line, encoding, catalog } = props;
  const paint = encoding.paintLine(line);
  return (
    <li>
      <LineBadge paint={paint}>{line.label || line.category}</LineBadge>
      <dl>
        <dt>
          {line.agency}
          <span className="fact-note">
            {line.ends[0] === line.ends[1]
              ? `Round trip from ${line.ends[0]}`
              : line.ends.join(" – ")}
          </span>
          <span className="fact-note">
            {MODE_NAME[line.mode].one}, category {line.category}
          </span>
        </dt>
        <LineColorFacts line={line} paint={paint} catalog={catalog} />
      </dl>
    </li>
  );
}

function CoverageTable({ lines, catalog }: { lines: LineColors; catalog: Catalog | null }) {
  const { registry } = lines;
  const shares = tripShares(registry);
  const cell = (mode: TransitMode, status: ColorStatus) =>
    registry.coverage.find((row) => row.mode === mode && (row.authority ?? "none") === status);
  const title = (id: string) => catalog?.datasets.find((set) => set.id === id);
  return (
    <>
      <p>
        No source has the colours of all lines. By scheduled trips, {shares.official.toFixed(1)}%
        have an official colour, {shares.community.toFixed(1)}% one collected by volunteers, and{" "}
        {shares.none.toFixed(1)}% none. The table counts lines of edition {registry.feedVersion}.
      </p>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Mode</th>
              {STATUSES.map((status) => (
                <th key={status} scope="col">
                  {STATUS_NAME[status]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {TRANSIT_MODES.map((mode) => (
              <tr key={mode}>
                <th scope="row">{MODE_NAME[mode].many}</th>
                {STATUSES.map((status) => (
                  <td key={status}>{formatCount(cell(mode, status)?.lines ?? 0)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul>
        {registry.sources.map((source) => {
          const dataset = title(source.datasetId);
          return (
            <li key={source.datasetId}>
              <strong>{dataset?.title ?? source.datasetId}</strong>
              {dataset && `, as of ${formatDate(dataset.referenceDate)}`}:{" "}
              {formatCount(source.recordsUsed)} of {formatCount(source.recordsWithColor)} colours
              used.{" "}
              {source.matchedBy === "journey"
                ? "Assigned through journeys that both files list under the same number."
                : "Assigned when operator, name and region fit exactly one line."}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function Filter(props: {
  label: string;
  value: string;
  options: readonly (readonly [value: string, name: string])[];
  onChange: (value: string) => void;
}) {
  return (
    <label>
      {props.label}
      <select
        value={props.value}
        onChange={(event) => {
          props.onChange(event.target.value);
        }}
      >
        <option value="">All</option>
        {props.options.map(([value, name]) => (
          <option key={value} value={value}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}
