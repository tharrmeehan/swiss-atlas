import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { Entity, Selection } from "../domain/contracts";
import { selectionId } from "../domain/contracts";
import { loadAtlas, loadCatalog } from "../domain/load";
import { SourcesDialog } from "../features/data-catalog/SourcesDialog";
import { Inspector } from "../features/inspector/Inspector";
import { LayerPanel } from "../features/layers/LayerPanel";
import { defaultOpacities, defaultVisibility, type LayerId } from "../features/layers/registry";
import type { MapController, Padding } from "../features/map/controller";
import { MapControls } from "../features/map/MapControls";
import { MapView } from "../features/map/MapView";
import type { MapStyleState } from "../features/map/style";
import { SearchBox } from "../features/search/SearchBox";
import { reducer, type AppState } from "./state";
import { initialTheme, storeTheme } from "./theme";
import { formatHash, parseHash, type Camera } from "./url";
import { useResource } from "./useResource";

const MOBILE = "(max-width: 1000px)";

/** Free space around the panels. Mirrors the layout in `app.css`. */
function panelPadding(withInspector: boolean): Padding {
  if (window.matchMedia(MOBILE).matches) {
    return {
      top: 90,
      right: 16,
      bottom: withInspector ? window.innerHeight * 0.45 : 100,
      left: 16,
    };
  }
  return { top: 32, right: withInspector ? 368 : 72, bottom: 48, left: 336 };
}

function initialState(): AppState {
  const fromUrl = parseHash(window.location.hash);
  return {
    theme: initialTheme(),
    visible: fromUrl.visible ?? defaultVisibility,
    opacity: defaultOpacities,
    selection: fromUrl.selectedId ? { kind: "entity", id: fromUrl.selectedId } : null,
    mapStatus: "loading",
    failed: [],
  };
}

export function App() {
  const [state, dispatch] = useReducer(reducer, null, initialState);
  const [initialCamera] = useState(() => parseHash(window.location.hash).camera);
  const [controller, setController] = useState<MapController | null>(null);
  const [zoom, setZoom] = useState(initialCamera?.zoom ?? 7);
  const [layersOpen, setLayersOpen] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const camera = useRef<Camera | undefined>(initialCamera);

  const atlas = useResource(loadAtlas);
  const catalog = useResource(loadCatalog);

  // A link may name a place that no longer exists; treat that as no selection.
  const selection =
    state.selection?.kind === "entity" && atlas.data && !atlas.data.get(state.selection.id)
      ? null
      : state.selection;
  const selectedId = selection ? selectionId(selection) : null;

  const mapStyle = useMemo<MapStyleState>(
    () => ({
      theme: state.theme,
      visible: state.visible,
      opacity: state.opacity,
      selectedId,
      fallback: state.failed.includes("geography"),
    }),
    [state.theme, state.visible, state.opacity, state.failed, selectedId],
  );

  const writeUrl = useCallback(() => {
    // Tile-only features cannot be found again from an id, so they stay out of the link.
    const linkable = selection?.kind === "entity" ? { selectedId: selection.id } : {};
    const hash = formatHash({
      ...(camera.current ? { camera: camera.current } : {}),
      ...linkable,
      visible: state.visible,
    });
    window.history.replaceState(null, "", hash || window.location.pathname);
  }, [selection, state.visible]);
  useEffect(writeUrl, [writeUrl]);

  // The app writes the hash with `replaceState`, which is silent. This event therefore means that
  // someone opened another atlas link in the same tab.
  useEffect(() => {
    const open = () => {
      window.location.reload();
    };
    window.addEventListener("hashchange", open);
    return () => {
      window.removeEventListener("hashchange", open);
    };
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = state.theme;
  }, [state.theme]);

  // A link with a place but no camera should open on that place.
  const pendingFocus = useRef(initialCamera === undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  const announceSelection = useRef(false);
  useEffect(() => {
    if (!pendingFocus.current || !controller || !atlas.data) return;
    pendingFocus.current = false;
    const entity = selection?.kind === "entity" ? atlas.data.get(selection.id) : undefined;
    if (entity) controller.show(entity, panelPadding(true));
  }, [controller, atlas.data, selection]);

  // After choosing from a list, continue at the details. Clicks on the map leave focus alone.
  useEffect(() => {
    if (!announceSelection.current || selectedId === null) return;
    announceSelection.current = false;
    heading.current?.focus({ preventScroll: true });
  }, [selectedId]);

  const select = (next: Selection | null) => {
    pendingFocus.current = false;
    dispatch({ type: "select", selection: next });
    if (next) setLayersOpen(false);
  };
  const visit = (entity: Entity) => {
    announceSelection.current = entity.id !== selectedId;
    select({ kind: "entity", id: entity.id });
    controller?.show(entity, panelPadding(true));
  };

  // Until the index is there, a linked place has no details to show.
  const inspecting = selection !== null && (selection.kind !== "entity" || atlas.data !== null);
  const failedTiles = state.failed.filter((name) => name !== "relief");
  return (
    <div className="app" data-inspecting={inspecting} data-map={state.mapStatus}>
      <main>
        <h1 className="visually-hidden">Swiss Atlas: map of Switzerland</h1>
        <MapView
          style={mapStyle}
          initialCamera={initialCamera}
          padding={() => panelPadding(false)}
          onController={setController}
          onUnsupported={() => {
            dispatch({ type: "map-status", status: "unsupported" });
          }}
          onReady={() => {
            dispatch({ type: "map-status", status: "ready" });
          }}
          onSelect={select}
          onCamera={(next) => {
            camera.current = next;
            setZoom(next.zoom);
            writeUrl();
          }}
          onSourceError={(tileset) => {
            dispatch({ type: "source-failed", tileset });
          }}
        />
        <MapNotice
          status={state.mapStatus}
          failed={failedTiles}
          onRetry={() => {
            dispatch({ type: "retry-sources" });
            controller?.reload();
          }}
        />
        <MapControls
          controller={state.mapStatus === "unsupported" ? null : controller}
          onFit={() => controller?.fitCountry(panelPadding(selection !== null))}
        />
      </main>

      <div className="side">
        <header className="masthead">
          <p className="wordmark">Swiss Atlas</p>
          <p className="tagline">A country in motion</p>
          <SearchBox
            atlas={atlas.data}
            error={atlas.error}
            onRetry={atlas.retry}
            onSelect={visit}
          />
        </header>
        <LayerPanel
          state={state}
          zoom={zoom}
          open={layersOpen}
          onOpenChange={setLayersOpen}
          onToggle={(id: LayerId) => {
            dispatch({ type: "toggle-layer", id });
          }}
          onOpacity={(id, value) => {
            dispatch({ type: "set-opacity", id, value });
          }}
          onReset={() => {
            dispatch({ type: "reset-layers" });
          }}
        />
      </div>

      {inspecting && (
        <Inspector
          headingRef={heading}
          selection={selection}
          atlas={atlas.data}
          catalog={catalog.data}
          onSelect={visit}
          onLocate={visit}
          onClose={() => {
            select(null);
            controller?.focus();
          }}
        />
      )}

      <footer className="attribution">
        <span>
          © <a href="https://www.swisstopo.admin.ch/">swisstopo</a>, Federal Offices of Transport
          and Statistics, <a href="https://data.sbb.ch/">data.sbb.ch</a>
        </span>
        <button
          type="button"
          onClick={() => {
            setSourcesOpen(true);
          }}
        >
          Data and sources
        </button>
        <button
          type="button"
          onClick={() => {
            const theme = state.theme === "light" ? "dark" : "light";
            storeTheme(theme);
            dispatch({ type: "set-theme", theme });
          }}
        >
          {state.theme === "light" ? "Dark map" : "Light map"}
        </button>
      </footer>

      <SourcesDialog
        open={sourcesOpen}
        catalog={catalog.data}
        error={catalog.error}
        onRetry={catalog.retry}
        onClose={() => {
          setSourcesOpen(false);
        }}
      />
    </div>
  );
}

type NoticeProps = {
  status: AppState["mapStatus"];
  failed: readonly string[];
  onRetry: () => void;
};

function MapNotice({ status, failed, onRetry }: NoticeProps) {
  if (status === "unsupported") {
    return (
      <div className="map-notice blocking" role="alert">
        <h2>This browser cannot draw the map</h2>
        <p>
          The map needs WebGL 2. Turn on hardware acceleration or try another browser. Search and
          place details still work.
        </p>
      </div>
    );
  }
  if (failed.length > 0) {
    return (
      <div className="map-notice" role="alert">
        <p>
          {failed.includes("geography")
            ? "The detailed map could not be loaded. You see simplified cantons instead."
            : `${failed.includes("mobility") ? "Rail, stations and roads" : "Water, land cover and place names"} could not be loaded.`}
        </p>
        <button type="button" onClick={onRetry}>
          Load map again
        </button>
      </div>
    );
  }
  return (
    <p className="map-notice" role="status" hidden={status !== "loading"}>
      {status === "loading" ? "Loading map…" : ""}
    </p>
  );
}
