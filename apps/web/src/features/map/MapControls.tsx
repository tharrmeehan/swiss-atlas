import { useEffect, useRef } from "react";
import type { MapController } from "./controller";

type Props = {
  controller: MapController | null;
  onFit: () => void;
  /** Looks at the buildings from the side, or leaves them. `null` while there are none. */
  tilt: { tilted: boolean; onTilt: () => void; onFlat: () => void } | null;
};

export function MapControls({ controller, onFit, tilt }: Props) {
  const needle = useRef<SVGSVGElement>(null);

  // Rotating the needle directly avoids a React render on every map frame.
  useEffect(
    () =>
      controller?.onRotate((bearing, pitch) => {
        if (needle.current) {
          needle.current.style.transform = `rotateX(${Math.min(pitch, 60)}deg) rotate(${-bearing}deg)`;
        }
      }),
    [controller],
  );

  const disabled = controller === null;
  return (
    <div className="map-controls" role="group" aria-label="Map controls">
      <button type="button" disabled={disabled} onClick={() => controller?.zoomBy(1)}>
        <Icon path="M10 4v12M4 10h12" />
        <span className="visually-hidden">Zoom in</span>
      </button>
      <button type="button" disabled={disabled} onClick={() => controller?.zoomBy(-1)}>
        <Icon path="M4 10h12" />
        <span className="visually-hidden">Zoom out</span>
      </button>
      <button type="button" disabled={disabled} onClick={() => controller?.resetNorth()}>
        <svg ref={needle} viewBox="0 0 20 20" aria-hidden="true">
          <path d="M10 2.5 13.4 10H6.6z" className="needle-north" />
          <path d="M10 17.5 6.6 10h6.8z" className="needle-south" />
        </svg>
        <span className="visually-hidden">Point north up</span>
      </button>
      <button type="button" disabled={disabled} onClick={onFit}>
        <Icon path="M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4" />
        <span className="visually-hidden">Show all of Switzerland</span>
      </button>
      {tilt && (
        <button
          type="button"
          disabled={disabled}
          title={tilt.tilted ? "Return to 2D" : "Tilt map"}
          onClick={tilt.tilted ? tilt.onFlat : tilt.onTilt}
        >
          {tilt.tilted ? (
            <span className="flat" aria-hidden="true">
              2D
            </span>
          ) : (
            <Icon path="M3 13.5 10 17l7-3.5M3 13.5v-7L10 3l7 3.5v7M3 6.5l7 3.5 7-3.5M10 10v7" />
          )}
          <span className="visually-hidden">{tilt.tilted ? "Return to 2D" : "Tilt map"}</span>
        </button>
      )}
    </div>
  );
}

function Icon({ path }: { path: string }) {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d={path} className="stroke" />
    </svg>
  );
}
