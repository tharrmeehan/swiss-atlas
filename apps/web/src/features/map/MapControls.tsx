import { useEffect, useRef } from "react";
import type { MapController } from "./controller";

type Props = { controller: MapController | null; onFit: () => void };

export function MapControls({ controller, onFit }: Props) {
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
