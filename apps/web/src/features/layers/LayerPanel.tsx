import { useId } from "react";
import type { AppState } from "../../app/state";
import { DENSITY_BREAKS, palettes, type Palette } from "../map/palette";
import { layers, type LayerDefinition, type LayerId } from "./registry";
import { Swatch } from "./Swatch";

type Props = {
  state: AppState;
  zoom: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onToggle: (id: LayerId) => void;
  onOpacity: (id: LayerId, value: number) => void;
  onReset: () => void;
};

const GROUPS = ["Geography", "Mobility", "Environment"] as const;

/** Legend and layer switches in one: every row shows the symbol exactly as the map draws it. */
export function LayerPanel({ state, zoom, open, onOpenChange, ...actions }: Props) {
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
  state: AppState;
  zoom: number;
  colors: Palette;
  onToggle: (id: LayerId) => void;
  onOpacity: (id: LayerId, value: number) => void;
};

function LayerRow({ layer, state, zoom, colors, onToggle, onOpacity }: RowProps) {
  const id = useId();
  const on = state.visible[layer.id];
  const failed = state.failed.includes(layer.tileset);
  const status = failed
    ? "Could not be loaded"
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
