import { useId } from "react";
import type { TransitLine, TransitMode } from "../../../domain/contracts";
import { palettes } from "../../map/palette";
import { GROUP_NAME, SERVICE_GROUPS } from "../categories";
import { COLOR_MODES, isColorMode, type ColorMode, type Encoding } from "../encoding";
import { COLOR_MODE_NAME, tripShares } from "./colorLabels";
import { LineBadge } from "./LineBadge";

export type ColorControl = {
  encoding: Encoding;
  wanted: ColorMode;
  /** `failed` also stands for a file of another timetable. */
  status: "loading" | "ready" | "failed";
  onChange: (mode: ColorMode) => void;
  onRetry: () => void;
  onExplain: () => void;
};

/** Chooses what the colours of vehicles mean and explains it. */
export function ColorLegend({ control }: { control: ColorControl }) {
  const { encoding, wanted, status, onChange, onRetry, onExplain } = control;
  const id = useId();
  return (
    <div className="color-legend">
      <div className="color-by">
        <label htmlFor={id}>Colour by</label>
        <select
          id={id}
          value={wanted}
          onChange={({ target }) => {
            if (isColorMode(target.value)) onChange(target.value);
          }}
        >
          {COLOR_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {COLOR_MODE_NAME[mode]}
            </option>
          ))}
        </select>
      </div>
      {encoding.by !== wanted && status === "loading" && (
        <p className="layer-status" role="status">
          Loading line colours…
        </p>
      )}
      {encoding.by !== wanted && status === "failed" && (
        <div role="alert">
          <p className="layer-status failed">
            Line colours could not be loaded. Colours show the means of transport.
          </p>
          <button type="button" className="text-button" onClick={onRetry}>
            Load line colours again
          </button>
        </div>
      )}
      <Meaning encoding={encoding} />
      {encoding.lines && encoding.by === "line" && (
        <button type="button" className="text-button" onClick={onExplain}>
          All lines and their colours
        </button>
      )}
    </div>
  );
}

function Meaning({ encoding }: { encoding: Encoding }) {
  const colors = palettes[encoding.theme];
  switch (encoding.by) {
    case "line":
      return <LineMeaning encoding={encoding} />;
    case "mode":
      return null;
    case "category":
      return (
        <Keys rows={SERVICE_GROUPS.map((group) => [colors.categories[group], GROUP_NAME[group]])} />
      );
    case "operator":
      return (
        <>
          <Keys
            rows={[
              ...encoding.operators.map(
                (agency) => [encoding.operatorColor(agency), agency] as const,
              ),
              [colors.otherOperator, "All other operators"],
            ]}
          />
          <p className="fact-note">The operators with the most lines. Colours chosen here.</p>
        </>
      );
    case "state":
      return (
        <>
          <Keys
            rows={[
              [colors.moving, "Moving"],
              [colors.standing, "Standing at a stop"],
            ]}
          />
          <p className="fact-note">As planned in the timetable. Says nothing about delays.</p>
        </>
      );
  }
}

function LineMeaning({ encoding }: { encoding: Encoding }) {
  if (!encoding.lines) return null;
  const { registry } = encoding.lines;
  const shares = tripShares(registry);
  const example = (wanted: (line: TransitLine) => boolean) => {
    const line = registry.lines.find((candidate) => candidate.label !== "" && wanted(candidate));
    return line && <LineBadge paint={encoding.paintLine(line)}>{line.label}</LineBadge>;
  };
  const ofLine = (authority: string, mode: TransitMode) => (line: TransitLine) =>
    line.mode === mode && line.color?.authority === authority && line.color.scope === "line";
  return (
    <>
      <ul className="color-keys">
        <li>
          {example(ofLine("official", "tram"))}
          <span>Official, {Math.round(shares.official)}% of trips</span>
        </li>
        <li>
          {example(ofLine("community", "rail"))}
          <span>Collected by volunteers, {Math.round(shares.community)}%</span>
        </li>
        <li>
          {example((line) => line.mode === "rail" && line.gap === "not_published")}
          <span>Not published, {Math.round(shares.none)}%</span>
        </li>
      </ul>
      <p className="fact-note">
        Every vehicle is drawn. Signs with the line appear as you zoom in, where there is room.
      </p>
    </>
  );
}

function Keys({ rows }: { rows: readonly (readonly [color: string, name: string])[] }) {
  return (
    <ul className="color-keys">
      {rows.map(([color, name]) => (
        <li key={name}>
          <span className="color-key" style={{ background: color }} />
          <span>{name}</span>
        </li>
      ))}
    </ul>
  );
}
