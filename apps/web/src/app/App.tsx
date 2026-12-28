import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { BBox, Entity, Selection } from "../domain/contracts";
import { selectionId } from "../domain/contracts";
import { loadAtlas, loadCatalog } from "../domain/load";
import { SourcesDialog } from "../features/data-catalog/SourcesDialog";
import { Inspector, InspectorPanel } from "../features/inspector/Inspector";
import { LayerPanel } from "../features/layers/LayerPanel";
import {
  defaultOpacities,
  defaultVisibility,
  SERVICE_LAYERS,
  type LayerId,
} from "../features/layers/registry";
import type { MapController, Padding } from "../features/map/controller";
import { MapControls } from "../features/map/MapControls";
import { MapView } from "../features/map/MapView";
import type { MapStyleState } from "../features/map/style";
import { Playback, type TripRef } from "../features/mobility/playback";
import { journeyFeatures } from "../features/mobility/rendering/route";
import { PlaybackBar } from "../features/mobility/ui/PlaybackBar";
import { TimetableStatus } from "../features/mobility/ui/TimetableStatus";
import { TripDetails, tripTitle } from "../features/mobility/ui/TripDetails";
import { useView } from "../features/mobility/ui/useView";
import { SearchBox } from "../features/search/SearchBox";
import { reducer, type AppState } from "./state";
import { initialTheme, storeTheme } from "./theme";
import { formatHash, parseHash, type Camera } from "./url";
import { useResource } from "./useResource";

const MOBILE = "(max-width: 1000px)";

/** Free space around the panels. Mirrors the layout in `app.css`. */
function panelPadding(withInspector: boolean): Padding {
  // The height of the playback bar depends on how many rows its controls need.
  const root = getComputedStyle(document.documentElement);
  const playback = Number.parseInt(root.getPropertyValue("--playback-height")) || 0;
  if (window.matchMedia(MOBILE).matches) {
    const sheet = withInspector ? window.innerHeight * 0.38 : 46;
    return { top: 90, right: 16, bottom: sheet + playback + 40, left: 16 };
  }
  return { top: 32, right: withInspector ? 368 : 72, bottom: playback + 56, left: 336 };
}

function initialState(): AppState {
  const fromUrl = parseHash(window.location.hash);
  return {
    theme: initialTheme(),
    visible: fromUrl.visible ?? defaultVisibility,
    opacity: defaultOpacities,
    selection: fromUrl.trip
      ? { kind: "trip", ...tripRef(fromUrl.trip) }
      : fromUrl.selectedId
        ? { kind: "entity", id: fromUrl.selectedId }
        : null,
    mapStatus: "loading",
    failed: [],
  };
}

const tripRef = ({ mode, trip, day }: TripRef): TripRef => ({ mode, trip, day });

function createPlayback(): Playback {
  const { time } = parseHash(window.location.hash);
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // A link with a time shows exactly that moment, so it waits for the visitor to press play.
  return new Playback({ at: time, autoplay: !reducedMotion && time === undefined, reducedMotion });
}

export function App() {
  const [state, dispatch] = useReducer(reducer, null, initialState);
  const [linked] = useState(() => parseHash(window.location.hash));
  const initialCamera = linked.camera;
  // Only the selection the page opened with can stem from an older edition of the timetable.
  const [linkedSelection] = useState(state.selection);
  const [playback] = useState(createPlayback);
  const [following, setFollowing] = useState(false);
  const [controller, setController] = useState<MapController | null>(null);
  const [zoom, setZoom] = useState(initialCamera?.zoom ?? 7);
  const [layersOpen, setLayersOpen] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const camera = useRef<Camera | undefined>(initialCamera);

  const atlas = useResource(loadAtlas);
  const catalog = useResource(loadCatalog);

  useEffect(() => {
    playback.start();
    return () => {
      playback.stop();
    };
  }, [playback]);
  const manifest = useView(playback, (view) => view.manifest);
  const modes = useView(playback, (view) => view.modes);
  const pausedMinute = useView(playback, ({ playing, calendar, instant }) =>
    playing || !calendar ? null : calendar.format(instant),
  );

  // A link may name a place or a trip that no longer exists; treat that as no selection.
  const outdated =
    state.selection?.kind === "trip"
      ? (state.selection === linkedSelection &&
          manifest !== null &&
          manifest.feedVersion !== linked.trip?.edition) ||
        (modes[state.selection.mode] === "ready" && playback.journey(state.selection) === null)
      : state.selection?.kind === "entity" &&
        atlas.data !== null &&
        !atlas.data.get(state.selection.id);
  const selection = outdated ? null : state.selection;
  const selectedTrip = selection?.kind === "trip" ? selection : null;
  const journey = useMemo(
    // The journey can be read as soon as the timetable of its mode is there.
    () =>
      selectedTrip && modes[selectedTrip.mode] === "ready" ? playback.journey(selectedTrip) : null,
    [playback, modes, selectedTrip],
  );
  const route = useMemo(() => {
    const timetable = selectedTrip && journey ? playback.timetable(selectedTrip.mode) : undefined;
    return timetable && journey ? journeyFeatures(timetable, journey.trip) : null;
  }, [playback, selectedTrip, journey]);
  const selectedId = selection ? selectionId(selection) : null;

  const mapStyle = useMemo<MapStyleState>(
    () => ({
      theme: state.theme,
      visible: state.visible,
      opacity: state.opacity,
      selectedId,
      fallback: state.failed.includes("geography"),
      journey: route,
    }),
    [state.theme, state.visible, state.opacity, state.failed, selectedId, route],
  );

  const shownModes = useMemo(
    () => new Set(SERVICE_LAYERS.flatMap(([layer, mode]) => (state.visible[layer] ? [mode] : []))),
    [state.visible],
  );
  useEffect(() => {
    playback.show(shownModes);
  }, [playback, shownModes]);
  useEffect(() => {
    playback.select(selectedTrip);
  }, [playback, selectedTrip]);
  // Vehicles wait for the first complete map. Drawing them earlier would keep it from settling.
  useEffect(() => {
    if (!controller || state.mapStatus !== "ready") return;
    controller.onPickVehicle((x, y, reach) => playback.pick(x, y, reach));
    playback.attach(controller);
    return () => {
      playback.attach(null);
    };
  }, [playback, controller, state.mapStatus]);
  const follow = useCallback(
    (on: boolean) => {
      controller?.setFollowPadding(panelPadding(true));
      // Following does not report the camera, so the link has to catch up afterwards.
      if (!on && controller) camera.current = controller.camera();
      setFollowing(on);
      playback.follow(on);
    },
    [playback, controller],
  );

  const writeUrl = useCallback(() => {
    // Tile-only features cannot be found again from an id, so they stay out of the link.
    const linkable =
      selection?.kind === "entity"
        ? { selectedId: selection.id }
        : selection?.kind === "trip"
          ? {
              trip: {
                edition: manifest?.feedVersion ?? linked.trip?.edition ?? "",
                ...tripRef(selection),
              },
            }
          : {};
    // Until the timetable is there, the moment from the link is still the one to keep.
    const time = manifest === null ? linked.time : pausedMinute;
    const hash = formatHash({
      ...(camera.current ? { camera: camera.current } : {}),
      ...linkable,
      ...(time ? { time } : {}),
      visible: state.visible,
    });
    window.history.replaceState(null, "", hash || window.location.pathname);
  }, [selection, manifest, linked, pausedMinute, state.visible]);
  useEffect(() => {
    // Browsers limit how often a page may write its address, and the time slider moves fast.
    const timer = setTimeout(writeUrl, 150);
    return () => {
      clearTimeout(timer);
    };
  }, [writeUrl, following]);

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
    if (selection?.kind === "trip" && !route) return;
    pendingFocus.current = false;
    if (route) controller.showArea(boundsOf(route), panelPadding(true));
    const entity = selection?.kind === "entity" ? atlas.data.get(selection.id) : undefined;
    if (entity) controller.show(entity, panelPadding(true));
  }, [controller, atlas.data, selection, route]);

  // After choosing from a list, continue at the details. Clicks on the map leave focus alone.
  useEffect(() => {
    if (!announceSelection.current || selectedId === null) return;
    announceSelection.current = false;
    heading.current?.focus({ preventScroll: true });
  }, [selectedId]);

  const select = (next: Selection | null) => {
    pendingFocus.current = false;
    follow(false);
    dispatch({ type: "select", selection: next });
    if (next) setLayersOpen(false);
  };
  const visit = (entity: Entity) => {
    announceSelection.current = entity.id !== selectedId;
    select({ kind: "entity", id: entity.id });
    controller?.show(entity, panelPadding(true));
  };

  const visitTrip = (trip: TripRef) => {
    announceSelection.current = true;
    select({ kind: "trip", ...tripRef(trip) });
  };
  const close = () => {
    select(null);
    controller?.focus();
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
          onFollowEnd={() => {
            follow(false);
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
          onFit={() => {
            follow(false);
            controller?.fitCountry(panelPadding(selection !== null));
          }}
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
          playback={playback}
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

      <PlaybackBar playback={playback} shown={shownModes} />

      {inspecting && selection.kind !== "trip" && (
        <Inspector
          headingRef={heading}
          selection={selection}
          playback={playback}
          atlas={atlas.data}
          catalog={catalog.data}
          onSelect={visit}
          onSelectTrip={visitTrip}
          onLocate={visit}
          onClose={close}
        />
      )}
      {selectedTrip && (
        <InspectorPanel
          label="Selected service"
          title={journey ? tripTitle(journey, selectedTrip) : "Scheduled service"}
          headingRef={heading}
          onClose={close}
        >
          {journey ? (
            <TripDetails
              playback={playback}
              trip={selectedTrip}
              journey={journey}
              atlas={atlas.data}
              catalog={catalog.data}
              following={following}
              onFollow={follow}
              onShowRoute={() => {
                follow(false);
                if (route) controller?.showArea(boundsOf(route), panelPadding(true));
              }}
              onSelect={visit}
            />
          ) : (
            <TimetableStatus playback={playback} modes={[selectedTrip.mode]} />
          )}
        </InspectorPanel>
      )}

      <footer className="attribution">
        <span>
          © <a href="https://www.swisstopo.admin.ch/">swisstopo</a>,{" "}
          <span className="long">Federal Offices of Transport and Statistics</span>
          <abbr className="short" title="Federal Offices of Transport and Statistics">
            FOT, FSO
          </abbr>
          , <a href="https://data.sbb.ch/">data.sbb.ch</a>,{" "}
          <a href="https://opentransportdata.swiss/">opentransportdata.swiss</a>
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
        playback={playback}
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

/** Box around the stops of a journey. */
function boundsOf(route: NonNullable<MapStyleState["journey"]>): BBox {
  const bounds: BBox = [180, 90, -180, -90];
  for (const { geometry } of route.features) {
    if (geometry.type !== "Point") continue;
    const [lon = 0, lat = 0] = geometry.coordinates;
    bounds[0] = Math.min(bounds[0], lon);
    bounds[1] = Math.min(bounds[1], lat);
    bounds[2] = Math.max(bounds[2], lon);
    bounds[3] = Math.max(bounds[3], lat);
  }
  return bounds;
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
