import { useId } from "react";
import type { AppState } from "../../app/state";
import type { Playback } from "../mobility/playback";
import { useView } from "../mobility/ui/useView";
import type { TransitMode } from "../../domain/contracts";
import { formatCount } from "../../domain/format";
import { DENSITY_BREAKS, palettes, type Palette } from "../map/palette";
import { layers, type LayerDefinition, type LayerId } from "./registry";
import { Swatch } from "./Swatch";

type Props = {
  state: AppState;
  playback: Playback;
  zoom: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onToggle: (id: LayerId) => void;
  onOpacity: (id: LayerId, value: number) => void;
  onReset: () => void;
};

const GROUPS = ["Services", "Geography", "Networks", "Environment"] as const;

/** Legend and layer switches in one: every row shows the symbol exactly as the map draws it. */
export function LayerPanel({ state, playback, zoom, open, onOpenChange, ...actions }: Props) {
  const colors = palettes[state.theme];
  return (
    <section className="layers" aria-label="Map layers" data-open={open}>
      <button
        type="button"
        className="sheet-handle"
        aria-expanded={open}
        aria-controls="layer-list"
        onClick={() => {
          onOpenChange(!open);
        }}
      >
        Map layers
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="m5 12.5 5-5 5 5" className="stroke" />
        </svg>
      </button>
      <div id="layer-list" className="layer-list">
        {GROUPS.map((group) => (
          <fieldset key={group}>
            <legend>{group}</legend>
            {layers
              .filter((layer) => layer.group === group)
              .map((layer) => (
                <LayerRow
                  key={layer.id}
                  layer={layer}
                  playback={playback}
                  state={state}
                  zoom={zoom}
                  colors={colors}
                  onToggle={actions.onToggle}
                  onOpacity={actions.onOpacity}
                />
              ))}
          </fieldset>
        ))}
        <button type="button" className="text-button" onClick={actions.onReset}>
          Restore default layers
        </button>
      </div>
    </section>
  );
}

type RowProps = {
  layer: LayerDefinition;
  playback: Playback;
  state: AppState;
  zoom: number;
  colors: Palette;
  onToggle: (id: LayerId) => void;
  onOpacity: (id: LayerId, value: number) => void;
};

function LayerRow({ layer, playback, state, zoom, colors, onToggle, onOpacity }: RowProps) {
  const id = useId();
  const on = state.visible[layer.id];
  const mode = typeof layer.source === "object" ? layer.source.timetable : null;
  const service = useServiceStatus(playback, mode);
  const failed = mode
    ? service === FAILED
    : typeof layer.source === "string" && state.failed.includes(layer.source);
  const status = failed
    ? FAILED
    : mode
      ? service
      : on && zoom < layer.fromZoom
        ? "Zoom in to see this layer"
        : on
          ? layer.note
          : undefined;
  const opacity = state.opacity[layer.id];
  return (
    <div className="layer-row" data-on={on}>
      <label>
        <input
          type="checkbox"
          checked={on}
          aria-labelledby={`${id}-name`}
          aria-describedby={status === undefined ? undefined : `${id}-status`}
          onChange={() => {
            onToggle(layer.id);
          }}
        />
        <span className="layer-name">
          <span id={`${id}-name`}>{layer.label}</span>
          {status !== undefined && (
            <span id={`${id}-status`} className={failed ? "layer-status failed" : "layer-status"}>
              {status}
            </span>
          )}
        </span>
        <Swatch id={layer.id} colors={colors} />
      </label>
      {failed && mode && (
        <button
          type="button"
          className="text-button layer-retry"
          onClick={() => {
            playback.retry();
          }}
        >
          Load {layer.label.toLowerCase()} again
        </button>
      )}
      {on && layer.id === "density" && <DensityScale colors={colors} />}
      {on && opacity !== undefined && (
        <label className="layer-opacity">
          <span>Strength</span>
          <input
            type="range"
            min={0.1}
            max={1}
            step={0.05}
            value={opacity}
            aria-label={`${layer.label} strength`}
            onChange={(event) => {
              onOpacity(layer.id, event.target.valueAsNumber);
            }}
          />
        </label>
      )}
    </div>
  );
}

const FAILED = "Could not be loaded";

/** Trips running at the simulated time. Counts stay correct when the layer is switched off. */
function useServiceStatus(playback: Playback, mode: TransitMode | null): string | undefined {
  return useView(playback, ({ modes, totals }) => {
    if (mode === null) return undefined;
    if (modes[mode] === "failed") return FAILED;
    if (modes[mode] === "loading") return "Loading timetable…";
    if (modes[mode] === "absent") return "Not in the timetable";
    const total = totals[mode];
    if (!total) return undefined;
    const running = total.moving + total.standing + total.unmapped;
    return total.unmapped > 0
      ? `${formatCount(running)} running, ${formatCount(total.unmapped)} of them not drawn`
      : `${formatCount(running)} running`;
  });
}

function DensityScale({ colors }: { colors: Palette }) {
  return (
    <ol className="density-scale" aria-label="People per square kilometre">
      {colors.density.map((color, index) => (
        <li key={color}>
          <span style={{ background: color }} />
          {index === 0 ? "0" : DENSITY_BREAKS[index - 1]}
        </li>
      ))}
    </ol>
  );
}
