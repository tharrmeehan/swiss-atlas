import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { BBox, Entity, Selection } from "../domain/contracts";
import { selectionId } from "../domain/contracts";
import { loadAtlas, loadCatalog } from "../domain/load";
import { Buildings } from "../features/buildings/model";
import { DEFAULT_QUALITY } from "../features/buildings/quality";
import { BuildingNotice } from "../features/buildings/ui/BuildingNotice";
import { useBuildings } from "../features/buildings/ui/useBuildings";
import { SourcesDialog } from "../features/data-catalog/SourcesDialog";
import { ImpactInspector } from "../features/impact/ui/ImpactInspector";
import { ImpactPanel } from "../features/impact/ui/ImpactPanel";
import { Inspector, InspectorPanel, type PlaceSelection } from "../features/inspector/Inspector";
import { LayerPanel } from "../features/layers/LayerPanel";
import { SidePanel, type View } from "../features/layers/SidePanel";
import {
  defaultOpacities,
  defaultVisibility,
  SERVICE_LAYERS,
  type LayerId,
} from "../features/layers/registry";
import type { MapController, Padding } from "../features/map/controller";
import { MapControls } from "../features/map/MapControls";
import { MapView } from "../features/map/MapView";
import { palettes } from "../features/map/palette";
import type { MapStyleState } from "../features/map/style";
import { loadLineColors } from "../features/mobility/data/colors";
import { DEFAULT_COLOR_MODE, Encoding } from "../features/mobility/encoding";
import { Playback, type TripRef } from "../features/mobility/playback";
import { journeyFeatures } from "../features/mobility/rendering/route";
import { PlaybackBar } from "../features/mobility/ui/PlaybackBar";
import { TimetableStatus } from "../features/mobility/ui/TimetableStatus";
import { TripDetails, tripTitle } from "../features/mobility/ui/TripDetails";
import { useView } from "../features/mobility/ui/useView";
import { mainDestination, numberOf } from "../features/population/engine/person";
import { Population } from "../features/population/model";
import { CourseCurve } from "../features/population/ui/Composition";
import { personTitle } from "../features/population/ui/labels";
import { ModelDialog } from "../features/population/ui/ModelDialog";
import { PersonDetails } from "../features/population/ui/PersonDetails";
import { PopulationPanel } from "../features/population/ui/PopulationPanel";
import { TerritoryPopulation } from "../features/population/ui/TerritoryPopulation";
import { usePopulation } from "../features/population/ui/usePopulation";
import { Roads } from "../features/roads/model";
import { boundsOf as driveBounds } from "../features/roads/rendering/route";
import { CarDetails } from "../features/roads/ui/CarDetails";
import { DriveSection } from "../features/roads/ui/DriveSection";
import { RUN_LABEL } from "../features/roads/ui/labels";
import { RoadDetails, RoadTitle } from "../features/roads/ui/RoadDetails";
import { RoadsDialog } from "../features/roads/ui/RoadsDialog";
import { CarCurve, RoadsPanel } from "../features/roads/ui/RoadsPanel";
import { useRoads } from "../features/roads/ui/useRoads";
import { formatTripInstanceId } from "../features/scenarios/engine/schema";
import { RiderDetails } from "../features/scenarios/ui/RiderDetails";
import { ScenarioPanel } from "../features/scenarios/ui/ScenarioPanel";
import { SearchBox } from "../features/search/SearchBox";
import { WALKER_ZOOM, Walks } from "../features/walking/model";
import { walkFeatures, wayBounds } from "../features/walking/rendering/way";
import { useWalks } from "../features/walking/ui/useWalks";
import { WalkCoverage } from "../features/walking/ui/WalkCoverage";
import { WalkerPanel } from "../features/walking/ui/WalkerPanel";
import { WalkSection } from "../features/walking/ui/WalkSection";
import {
  defaultPopulation,
  defaultRoads,
  defaultScenarios,
  reducer,
  shownLayers,
  type AppState,
} from "./state";
import { initialTheme, storeTheme } from "./theme";
import { formatHash, parseHash, type Camera } from "./url";
import { useDrives } from "./useDrives";
import { useFlows } from "./useFlows";
import { useImpact } from "./useImpact";
import { useResource } from "./useResource";
import { useScenarios } from "./useScenarios";

const MOBILE = "(max-width: 1000px)";
/** Steep enough to see walls, flat enough to keep the map readable. */
const TILT = 50;
/** Below this, the map counts as seen from above. */
const TILTED = 5;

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

/** For ways that matter up to their ends, which the map buttons of a phone would cover. */
function wayPadding(): Padding {
  const padding = panelPadding(true);
  return { ...padding, right: Math.max(padding.right, 64) };
}

function initialState(): AppState {
  const fromUrl = parseHash(window.location.hash);
  return {
    theme: initialTheme(),
    visible: fromUrl.visible ?? defaultVisibility,
    opacity: defaultOpacities,
    colorBy: fromUrl.colorBy ?? DEFAULT_COLOR_MODE,
    quality: fromUrl.quality ?? DEFAULT_QUALITY,
    selection: fromUrl.trip
      ? { kind: "trip", ...tripRef(fromUrl.trip) }
      : fromUrl.person
        ? { kind: "person", person: fromUrl.person.person }
        : fromUrl.car
          ? { kind: "car", driver: fromUrl.car.driver }
          : fromUrl.road
            ? { kind: "car_road", edge: fromUrl.road.edge }
            : fromUrl.selectedId
              ? { kind: "entity", id: fromUrl.selectedId }
              : null,
    // A fictional resident can only be shown together with the population.
    population: {
      ...(fromUrl.population ?? defaultPopulation),
      open: fromUrl.population !== undefined || fromUrl.person !== undefined,
      vehicles:
        (fromUrl.trip !== undefined && fromUrl.population !== undefined) ||
        (fromUrl.population?.vehicles ?? false),
    },
    // The same holds for a simulated car or its road. One view at a time: residents come first.
    roads: {
      ...(fromUrl.roads ?? defaultRoads),
      open:
        fromUrl.population === undefined &&
        fromUrl.person === undefined &&
        (fromUrl.roads !== undefined || fromUrl.car !== undefined || fromUrl.road !== undefined),
    },
    scenarios: defaultScenarios,
    mapStatus: "loading",
    failed: [],
  };
}

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const tripRef = ({ mode, trip, day }: TripRef): TripRef => ({ mode, trip, day });

function createPlayback(): Playback {
  const { time } = parseHash(window.location.hash);
  const still = reducedMotion();
  // A link with a time shows exactly that moment, so it waits for the visitor to press play.
  return new Playback({ at: time, autoplay: !still && time === undefined, reducedMotion: still });
}

/** Something to wait for that opens once. */
function createGate(): { opened: Promise<void>; open: () => void } {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    opened,
    open: () => {
      open();
    },
  };
}

export function App() {
  const [state, dispatch] = useReducer(reducer, null, initialState);
  const [linked] = useState(() => parseHash(window.location.hash));
  const initialCamera = linked.camera;
  // Only the selection the page opened with can stem from an older edition of the timetable.
  const [linkedSelection] = useState(state.selection);
  const [playback] = useState(createPlayback);
  const [population] = useState(() => new Population(playback));
  const [walks] = useState(() => new Walks(playback, population));
  const [roads] = useState(() => new Roads(playback, population));
  const [buildings] = useState(() => new Buildings());
  const [following, setFollowing] = useState(false);
  const [controller, setController] = useState<MapController | null>(null);
  const [zoom, setZoom] = useState(initialCamera?.zoom ?? 7);
  const [tilted, setTilted] = useState((initialCamera?.pitch ?? 0) > TILTED);
  const [layersOpen, setLayersOpen] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState<false | "sources" | "colors">(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [roadsOpen, setRoadsOpen] = useState(false);
  const camera = useRef<Camera | undefined>(initialCamera);

  const atlas = useResource(loadAtlas);
  const catalog = useResource(loadCatalog);
  const [mapSettled] = useState(createGate);
  const [loadColors] = useState(
    () => (signal: AbortSignal) => loadLineColors(signal, mapSettled.opened),
  );
  const colorFile = useResource(loadColors);
  useEffect(() => {
    if (state.mapStatus !== "loading") mapSettled.open();
  }, [state.mapStatus, mapSettled]);

  useEffect(() => {
    playback.start();
    population.start();
    walks.start();
    roads.start();
    return () => {
      roads.stop();
      walks.stop();
      population.stop();
      playback.stop();
    };
  }, [playback, population, walks, roads]);
  useEffect(() => {
    population.setAtlas(atlas.data);
  }, [population, atlas.data]);
  const peopled = state.population.open;
  useEffect(() => {
    population.show(peopled ? state.population.measure : null);
  }, [population, peopled, state.population.measure]);
  const populationStatus = usePopulation(population, (view) => view.status);
  const populationManifest = usePopulation(population, (view) => view.manifest);
  // Changes when everybody of another commune has arrived.
  const communes = usePopulation(population, (view) => view.communes);
  const roadManifest = useRoads(roads, (view) => view.manifest);
  const manifest = useView(playback, (view) => view.manifest);
  const modes = useView(playback, (view) => view.modes);
  // Routes are numbered anew with every timetable, so colours of another edition would be wrong.
  const outdatedColors =
    colorFile.data !== null &&
    manifest !== null &&
    colorFile.data.registry.feedVersion !== manifest.feedVersion;
  const lineColors = manifest === null || outdatedColors ? null : colorFile.data;
  const encoding = useMemo(
    () => new Encoding(state.colorBy, lineColors, state.theme),
    [state.colorBy, lineColors, state.theme],
  );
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
      : state.selection?.kind === "person"
        ? populationManifest !== null &&
          ((state.selection === linkedSelection &&
            populationManifest.buildId !== linked.person?.build) ||
            state.selection.person >= populationManifest.modelledResidents)
        : state.selection?.kind === "car" || state.selection?.kind === "car_road"
          ? roadManifest !== null &&
            ((state.selection === linkedSelection &&
              roadManifest.buildId !== (linked.car ?? linked.road)?.build) ||
              (state.selection.kind === "car"
                ? state.selection.driver >= (populationManifest?.modelledResidents ?? Infinity)
                : state.selection.edge >= roadManifest.segments * 2))
          : state.selection?.kind === "entity" &&
            atlas.data !== null &&
            !atlas.data.get(state.selection.id);
  const selection = outdated ? null : state.selection;
  const vehiclesShown = peopled
    ? state.population.vehicles
    : !state.roads.open || state.roads.vehicles;
  const selectedTrip = selection?.kind === "trip" && vehiclesShown ? selection : null;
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
  const routeColor =
    selectedTrip && journey ? encoding.way(journey.route, selectedTrip.mode) : null;
  const chosen =
    selection?.kind === "person"
      ? selection.person
      : selection?.kind === "car"
        ? selection.driver
        : null;
  // The resident who is selected, or who drives the selected car.
  const resident = useMemo(
    () =>
      chosen !== null && populationStatus === "ready" && communes >= 0
        ? population.person(chosen)
        : null,
    [population, populationStatus, communes, chosen],
  );
  const person = selection?.kind === "person" ? resident : null;
  const personOnMap = peopled ? (person?.sampled ?? null) : null;
  const walkersShown = peopled ? state.population.walkers : state.roads.open && state.roads.walkers;
  useEffect(() => {
    walks.show(walkersShown);
  }, [walks, walkersShown]);
  useEffect(() => {
    walks.select(personOnMap);
  }, [walks, personOnMap]);
  // Renders again when the walks of a commune arrive.
  useWalks(walks, (view) => view.regions);
  // The walk of the selected resident that is under way, comes next, or was the last one.
  const wayRef = usePopulation(population, ({ day }) => {
    const all =
      personOnMap === null ? [] : (walks.evaluatorOf(personOnMap)?.walksOf(personOnMap) ?? []);
    const next = all.find(({ arrival }) => !day?.modelled || day.minute < arrival);
    return (next ?? all.at(-1))?.walk ?? null;
  });
  const way = useMemo(() => {
    const evaluator = personOnMap === null ? null : walks.evaluatorOf(personOnMap);
    return evaluator && wayRef !== null ? walkFeatures(evaluator.region, wayRef) : null;
  }, [walks, personOnMap, wayRef]);
  const selectedId = selection ? selectionId(selection) : null;
  const selectedPlace =
    person && population.loaded
      ? (population.loaded.ids[person.home] ?? null)
      : selection?.kind === "person"
        ? null
        : selectedId;
  const flows = useFlows({
    population,
    atlas: atlas.data,
    choice: peopled ? state.population.flows : "none",
    selection,
    person,
  });
  const drives = useDrives({
    roads,
    playback,
    state: state.roads,
    population: state.population,
    selection,
    resident: selection?.kind === "car" || peopled ? resident : null,
  });
  const scenarios = useScenarios({
    open: state.scenarios.open,
    playback,
    population,
    encoding,
  });
  const impact = useImpact({
    open: state.scenarios.open,
    scenarios,
    playback,
    atlas: atlas.data,
    encoding,
  });
  // The way to a destination, or the trip of a rider that was opened from the analysis.
  const inspectsImpact = impact.active && selection === null && scenarios.selectedOutcome === null;
  const compared = inspectsImpact ? impact.comparison : null;
  const comparison = compared ?? scenarios.comparison;
  const comparisonColor = compared ? impact.comparisonColor : scenarios.comparisonColor;
  const visible = useMemo(() => shownLayers(state), [state]);

  const mapStyle = useMemo<MapStyleState>(
    () => ({
      theme: state.theme,
      visible,
      opacity: state.opacity,
      // The outline of the home commune would look like part of a way.
      selectedId: way || drives.route || comparison ? null : selectedPlace,
      fallback: state.failed.includes("geography"),
      journey: comparison ?? route ?? way ?? drives.route,
      journeyColor: comparison ? comparisonColor : routeColor,
      population: peopled ? { measure: state.population.measure } : null,
      flows,
      roads: drives.style,
      impact: impact.points,
    }),
    [
      state.theme,
      visible,
      state.opacity,
      state.failed,
      state.population.measure,
      peopled,
      selectedPlace,
      comparison,
      comparisonColor,
      route,
      routeColor,
      way,
      flows,
      drives.route,
      drives.style,
      impact.points,
    ],
  );

  const buildingStatus = useBuildings(buildings);
  const analysing = peopled || state.roads.open || state.scenarios.open;
  useEffect(() => {
    buildings.wish({
      on: visible.buildings,
      quality: state.quality,
      theme: state.theme,
      quiet: analysing,
    });
  }, [buildings, visible.buildings, state.quality, state.theme, analysing]);
  useEffect(() => {
    if (!controller || state.mapStatus !== "ready") return;
    buildings.attach(controller);
    return () => {
      buildings.attach(null);
    };
  }, [buildings, controller, state.mapStatus]);

  const shownModes = useMemo(
    () => new Set(SERVICE_LAYERS.flatMap(([layer, mode]) => (visible[layer] ? [mode] : []))),
    [visible],
  );
  useEffect(() => {
    playback.show(shownModes);
  }, [playback, shownModes]);
  useEffect(() => {
    playback.select(selectedTrip);
  }, [playback, selectedTrip]);
  useEffect(() => {
    controller?.encode(encoding);
  }, [controller, encoding]);
  // Vehicles wait for the first complete map. Drawing them earlier would keep it from settling.
  useEffect(() => {
    if (!controller || state.mapStatus !== "ready") return;
    controller.onPickVehicle((x, y, reach) => playback.pick(x, y, reach));
    playback.attach(controller);
    return () => {
      playback.attach(null);
    };
  }, [playback, controller, state.mapStatus]);
  useEffect(() => {
    population.attach(controller);
    return () => {
      population.attach(null);
    };
  }, [population, controller]);
  useEffect(() => {
    if (!controller || state.mapStatus !== "ready") return;
    controller.onPickWalker((x, y, reach) => {
      const row = walks.pick(x, y, reach);
      const records = population.loaded?.records;
      return row === null || !records ? null : numberOf(records, row);
    });
    walks.attach(controller);
    walks.look(controller.bounds(), controller.zoom());
    return () => {
      walks.attach(null);
    };
  }, [walks, population, controller, state.mapStatus]);
  useEffect(() => {
    if (!controller || state.mapStatus !== "ready") return;
    controller.onPickCar((x, y, reach) => roads.pick(x, y, reach));
    roads.attach(controller);
    roads.look(controller.bounds(), controller.zoom());
    return () => {
      roads.attach(null);
    };
  }, [roads, controller, state.mapStatus]);
  const follow = useCallback(
    (on: boolean) => {
      controller?.setFollowPadding(panelPadding(true));
      // Following does not report the camera, so the link has to catch up afterwards.
      if (!on && controller) camera.current = controller.camera();
      setFollowing(on);
      // Only one of them has something selected.
      playback.follow(on);
      walks.follow(on);
      roads.follow(on);
    },
    [playback, walks, roads, controller],
  );
  useEffect(() => {
    if (!following) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") follow(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [following, follow]);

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
          : selection?.kind === "person"
            ? {
                person: {
                  build: populationManifest?.buildId ?? linked.person?.build ?? "",
                  person: selection.person,
                },
              }
            : selection?.kind === "car"
              ? {
                  car: {
                    build: roadManifest?.buildId ?? linked.car?.build ?? "",
                    driver: selection.driver,
                  },
                }
              : selection?.kind === "car_road"
                ? {
                    road: {
                      build: roadManifest?.buildId ?? linked.road?.build ?? "",
                      edge: selection.edge,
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
      colorBy: state.colorBy,
      ...(state.visible.buildings ? { quality: state.quality } : {}),
      population: state.population,
      roads: state.roads,
    });
    window.history.replaceState(null, "", hash || window.location.pathname);
  }, [
    selection,
    manifest,
    populationManifest,
    roadManifest,
    linked,
    pausedMinute,
    state.visible,
    state.colorBy,
    state.quality,
    state.population,
    state.roads,
  ]);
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
  const impactButton = useRef<HTMLButtonElement>(null);
  /** Counts what the visitor asked for, so that a late answer cannot override a newer wish. */
  const wish = useRef(0);
  useEffect(() => {
    if (!pendingFocus.current || !controller || !atlas.data) return;
    if (selection?.kind === "trip" && !route) return;
    if (selection?.kind === "person" && !person) return;
    if (selection?.kind === "car" && !drives.route) return;
    pendingFocus.current = false;
    const home = selectedPlace === null ? undefined : atlas.data.get(selectedPlace);
    if (person && home) controller.showArea(surroundings(home), panelPadding(true));
    if (route) controller.showArea(boundsOf(route), panelPadding(true));
    if (selection?.kind === "car" && drives.drive) {
      controller.showArea(driveBounds(drives.drive), wayPadding(), 15);
    }
    const entity = selection?.kind === "entity" ? atlas.data.get(selection.id) : undefined;
    if (entity && peopled && entity.kind === "municipality") {
      controller.showArea(surroundings(entity), panelPadding(true));
    } else if (entity) controller.show(entity, panelPadding(true));
  }, [
    controller,
    atlas.data,
    selection,
    route,
    person,
    selectedPlace,
    peopled,
    drives.route,
    drives.drive,
  ]);

  const awaitsRoute = useRef(false);
  /** Somebody was picked to go along with, but the drive is still on its way. */
  const awaitsRide = useRef(false);
  useEffect(() => {
    if (!awaitsRide.current || !drives.drive || !controller) return;
    awaitsRide.current = false;
    const clock = roads.clock(playback.view().instant);
    const running =
      clock !== null &&
      clock >= drives.drive.start &&
      clock < drives.drive[roads.view().run].arrival;
    if (running && !reducedMotion()) {
      controller.approach({ ...roads.locate(drives.drive, clock), state: 0 }, 14.5);
    } else controller.showArea(driveBounds(drives.drive), wayPadding(), 16);
  }, [controller, drives.drive, roads, playback]);
  useEffect(() => {
    if (!awaitsRoute.current || !drives.drive || !controller) return;
    awaitsRoute.current = false;
    controller.showArea(driveBounds(drives.drive), wayPadding(), 16);
  }, [controller, drives.drive]);

  // After choosing from a list, continue at the details. Clicks on the map leave focus alone.
  useEffect(() => {
    if (!announceSelection.current || selectedId === null) return;
    announceSelection.current = false;
    heading.current?.focus({ preventScroll: true });
  }, [selectedId]);

  const select = (next: Selection | null) => {
    pendingFocus.current = false;
    awaitsRoute.current = false;
    awaitsRide.current = false;
    wish.current++;
    follow(false);
    // Residents have their details in the view of the population, cars in the one of the roads.
    if (next?.kind === "person" && !peopled) {
      dispatch({ type: "population", change: { open: true } });
    }
    if (next?.kind === "car" && !state.roads.open) {
      dispatch({ type: "roads", change: { open: true } });
    }
    dispatch({ type: "select", selection: next });
    if (next) setLayersOpen(false);
  };
  const visit = (entity: Entity) => {
    announceSelection.current = entity.id !== selectedId;
    select({ kind: "entity", id: entity.id });
    if (peopled && entity.kind === "municipality") {
      controller?.showArea(surroundings(entity), panelPadding(true));
    } else controller?.show(entity, panelPadding(true));
  };

  const visitTrip = (trip: TripRef) => {
    if (!vehiclesShown) {
      dispatch({ type: peopled ? "population" : "roads", change: { vehicles: true } });
    }
    announceSelection.current = true;
    select({ kind: "trip", ...tripRef(trip) });
  };
  const visitPerson = (number: number) => {
    announceSelection.current = true;
    select({ kind: "person", person: number });
  };
  const visitWalker = async (commune?: number) => {
    const asked = ++wish.current;
    const next = await walks.another(commune);
    // The file of a commune can take a while. Whoever did something else meanwhile meant that.
    if (next === null || wish.current !== asked) return;
    const records = population.loaded?.records;
    if (!records) return;
    visitPerson(numberOf(records, next));
    const evaluator = walks.evaluatorOf(next);
    const minute = population.minuteAt(playback.view().instant) ?? 0;
    const all = evaluator?.walksOf(next) ?? [];
    const walk = all.find(({ arrival }) => minute < arrival) ?? all.at(-1);
    if (evaluator && walk) {
      controller?.showArea(wayBounds(evaluator.region, walk.walk), wayPadding(), 16);
    }
  };
  const openView = (view: View) => {
    wish.current++;
    if (view === "map") {
      dispatch({ type: "population", change: { open: false } });
      dispatch({ type: "roads", change: { open: false } });
      dispatch({ type: "scenarios", change: { open: false } });
    } else if (view === "scenarios") {
      dispatch({ type: "scenarios", change: { open: true } });
    } else dispatch({ type: view, change: { open: true } });
    // Every view keeps the selection it can show details about.
    const { kind } = selection ?? {};
    const lost =
      (kind === "person" && view !== "population") ||
      ((kind === "car" || kind === "car_road") && view !== "roads") ||
      (kind === "trip" && view !== "map" && view !== "scenarios" && !state[view].vehicles);
    if (lost) select(null);
  };
  const visitCar = (driver: number) => {
    announceSelection.current = true;
    select({ kind: "car", driver });
  };
  const showRoute = () => {
    // The file with this route may still be on its way.
    awaitsRoute.current = !drives.drive;
    if (drives.drive) controller?.showArea(driveBounds(drives.drive), wayPadding(), 16);
  };
  /** Pick somebody on the road and go along. */
  const followDriver = async () => {
    const asked = ++wish.current;
    const driver = await roads.another(playback.view().instant);
    // Whoever did something else meanwhile meant that.
    if (driver === null || wish.current !== asked) return;
    visitCar(driver);
    awaitsRide.current = true;
    if (!reducedMotion()) follow(true);
  };
  /** Home and main destination of the selected resident. */
  const showPerson = () => {
    const loaded = population.loaded;
    if (!person || !loaded || !atlas.data) return;
    const places = [person.home, mainDestination(person)].flatMap((zone) => {
      const entity = zone === null ? undefined : atlas.data?.get(loaded.ids[zone] ?? "");
      return entity ? [entity.bbox] : [];
    });
    if (places.length > 0) controller?.showArea(union(places), panelPadding(true));
  };
  const close = () => {
    select(null);
    controller?.focus();
  };

  // Until the index is there, a linked place has no details to show.
  // A place, train or person that was selected meanwhile covers it, and closing that brings it back.
  const impactInspecting = inspectsImpact && impact.status === "ready" && impact.originId !== null;
  const scenarioInspecting =
    impactInspecting || (state.scenarios.open && scenarios.selectedOutcome !== null);
  const inspecting =
    scenarioInspecting ||
    (selection !== null && (selection.kind !== "entity" || atlas.data !== null));
  const failedTiles = state.failed.filter((name) => name !== "relief");
  return (
    <div
      className="app"
      data-inspecting={inspecting}
      data-map={state.mapStatus}
      data-buildings={buildingStatus}
    >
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
          onSelect={(next) => {
            if (next?.kind === "entity" && impact.pick(next.id)) {
              setLayersOpen(false);
              if (selection !== null) select(null);
            } else select(next);
          }}
          onCamera={(next) => {
            camera.current = next;
            setZoom(next.zoom);
            setTilted(next.pitch > TILTED);
            if (controller) {
              walks.look(controller.bounds(), next.zoom);
              roads.look(controller.bounds(), next.zoom);
            }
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
          tilt={
            visible.buildings
              ? {
                  tilted,
                  onTilt: () => controller?.tilt(TILT),
                  onFlat: () => {
                    controller?.tilt(0);
                    dispatch({ type: "toggle-layer", id: "buildings" });
                    // The button goes away with the buildings.
                    controller?.focus();
                  },
                }
              : null
          }
        />
        <BuildingNotice
          status={buildingStatus}
          onRetry={() => {
            buildings.retry();
            // The button goes away when the rest arrives.
            controller?.focus();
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
        <SidePanel
          view={
            state.scenarios.open
              ? "scenarios"
              : peopled
                ? "population"
                : state.roads.open
                  ? "roads"
                  : "map"
          }
          open={layersOpen}
          onOpenChange={setLayersOpen}
          onView={openView}
        >
          {state.scenarios.open && impact.active ? (
            <ImpactPanel
              impact={impact}
              colors={palettes[state.theme]}
              compareMode={scenarios.compareMode}
              onCompareMode={scenarios.setCompareMode}
              onSelectOrigin={(id) => {
                if (selection !== null) select(null);
                impact.selectOrigin(id);
                setLayersOpen(false);
              }}
              onShowRegion={() => {
                follow(false);
                setLayersOpen(false);
                if (impact.points && impact.points.features.length > 0)
                  controller?.showArea(boundsOf(impact.points), panelPadding(true));
              }}
              onRun={() => {
                scenarios.run();
                // Scenario Lab opens the first rider after a run. Here the overview comes first.
                scenarios.selectOutcome(null);
              }}
              onRestore={scenarios.reset}
              onClose={() => {
                impact.close();
                focusLater(impactButton);
              }}
            />
          ) : state.scenarios.open ? (
            <ScenarioPanel
              scenarios={scenarios}
              encoding={encoding}
              onRun={() => {
                scenarios.run();
                setLayersOpen(false);
              }}
              impactRef={impactButton}
              onImpact={() => {
                if (selection !== null) select(null);
                impact.open();
              }}
              onReset={() => {
                scenarios.reset();
              }}
              onSelectOutcome={(demandId) => {
                scenarios.selectOutcome(demandId);
                setLayersOpen(false);
                const found = scenarios.result?.outcomes.find(
                  (o) => o.demand.demandId === demandId,
                );
                if (found?.firstDivergence) playback.seek(found.firstDivergence.timeMs);
              }}
              onSelectRoadOutcome={(demandId) => {
                scenarios.selectRoadOutcome(demandId);
                setLayersOpen(false);
              }}
              onFocusDeparture={(service) => {
                playback.pause();
                playback.seek(service.firstBoardMs);
              }}
              onFocusSeconds={(seconds) => {
                const cal = playback.view().calendar;
                if (!cal) return;
                const day = cal.dayIndex(scenarios.baseline?.serviceDate ?? "2027-01-13");
                if (day !== null) {
                  playback.pause();
                  playback.seek(cal.midnight(day) + seconds * 1000);
                }
              }}
            />
          ) : state.roads.open ? (
            <RoadsPanel
              roads={roads}
              population={population}
              state={state.roads}
              theme={state.theme}
              onChange={(change) => {
                if (change.vehicles === false && selectedTrip) select(null);
                dispatch({ type: "roads", change });
              }}
              onFollowDriver={() => {
                void followDriver();
              }}
              onVisit={() => {
                follow(false);
                setLayersOpen(false);
                population.goToModelDay();
                population.goToMinute(roads.busiest());
                if (roadManifest) controller?.showArea(roadManifest.bbox, panelPadding(false));
              }}
              onExplain={() => {
                setRoadsOpen(true);
              }}
            />
          ) : peopled ? (
            <PopulationPanel
              population={population}
              state={state.population}
              theme={state.theme}
              onChange={(change) => {
                if (change.vehicles === false && selectedTrip) select(null);
                dispatch({ type: "population", change });
              }}
              onExplain={() => {
                setModelOpen(true);
              }}
              walkers={
                <WalkerPanel
                  walks={walks}
                  population={population}
                  atlas={atlas.data}
                  shown={state.population.walkers}
                  onShow={(walkers) => {
                    dispatch({ type: "population", change: { walkers } });
                  }}
                  onRandom={() => {
                    void visitWalker();
                  }}
                  onVisit={(region) => {
                    follow(false);
                    setLayersOpen(false);
                    controller?.showPlace(region.center, WALKER_ZOOM + 1.5, panelPadding(false));
                  }}
                />
              }
            />
          ) : (
            <LayerPanel
              state={state}
              playback={playback}
              zoom={zoom}
              color={{
                encoding,
                wanted: state.colorBy,
                status:
                  outdatedColors || colorFile.error !== null
                    ? "failed"
                    : lineColors
                      ? "ready"
                      : "loading",
                onChange: (mode) => {
                  dispatch({ type: "color-by", mode });
                },
                onRetry: colorFile.retry,
                onExplain: () => {
                  setSourcesOpen("colors");
                },
              }}
              buildings={buildingStatus}
              onQuality={(quality) => {
                dispatch({ type: "quality", quality });
              }}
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
          )}
        </SidePanel>
      </div>

      <PlaybackBar
        playback={playback}
        shown={shownModes}
        other={
          peopled
            ? {
                label: <ModelLabel population={population} />,
                curve: <ModelCurve population={population} theme={state.theme} />,
              }
            : state.roads.open
              ? {
                  label: <RoadsLabel roads={roads} population={population} />,
                  curve: <RoadsCurve roads={roads} population={population} />,
                }
              : undefined
        }
      />

      {inspecting && selection !== null && isPlace(selection) && (
        <Inspector
          headingRef={heading}
          selection={selection}
          playback={playback}
          encoding={encoding}
          atlas={atlas.data}
          catalog={catalog.data}
          onSelect={visit}
          onSelectTrip={visitTrip}
          onLocate={visit}
          onClose={close}
          population={(entity) =>
            peopled && atlas.data ? (
              <TerritoryPopulation
                population={population}
                entity={entity}
                atlas={atlas.data}
                colors={palettes[state.theme]}
                flows={state.population.flows}
                onSelect={visit}
                onSelectPerson={visitPerson}
              />
            ) : (
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  openView("population");
                }}
              >
                Show the fictional population
              </button>
            )
          }
        />
      )}
      {selection?.kind === "person" && (
        <InspectorPanel
          label="Fictional resident"
          title={personTitle(selection.person)}
          headingRef={heading}
          onClose={close}
        >
          {person && population.loaded && populationManifest ? (
            <PersonDetails
              population={population}
              person={person}
              records={population.loaded.records}
              manifest={populationManifest}
              atlas={atlas.data}
              colors={palettes[state.theme]}
              onSelect={visit}
              onSelectPerson={visitPerson}
              onShow={() => {
                follow(false);
                showPerson();
              }}
              drives={
                <DriveSection
                  roads={roads}
                  playback={playback}
                  person={person}
                  onShowCar={() => {
                    visitCar(person.person);
                    awaitsRoute.current = true;
                  }}
                />
              }
              walks={
                <WalkSection
                  walks={walks}
                  population={population}
                  playback={playback}
                  person={person}
                  atlas={atlas.data}
                  following={following}
                  onFollow={follow}
                  onShowWay={(walk) => {
                    follow(false);
                    const evaluator =
                      person.sampled === null ? null : walks.evaluatorOf(person.sampled);
                    if (!evaluator) return;
                    const box = wayBounds(evaluator.region, walk.walk);
                    controller?.showArea(box, wayPadding(), 16);
                  }}
                  onAnother={() => {
                    void visitWalker(
                      person.sampled === null
                        ? undefined
                        : walks.homeRegion(person.sampled)?.number,
                    );
                  }}
                />
              }
            />
          ) : (
            <p role="status">
              {populationStatus === "failed"
                ? "The population could not be loaded."
                : "Loading the population…"}
            </p>
          )}
        </InspectorPanel>
      )}
      {selection?.kind === "car" && (
        <InspectorPanel
          label="Simulated car"
          title={`Car of ${personTitle(selection.driver)}`}
          headingRef={heading}
          onClose={close}
        >
          <CarDetails
            roads={roads}
            population={population}
            playback={playback}
            driver={selection.driver}
            person={resident}
            planned={drives.planned}
            drive={drives.drive}
            atlas={atlas.data}
            following={following}
            onFollow={(on) => {
              follow(on);
              const clock = roads.clock(playback.view().instant);
              if (!on || clock === null || !drives.drive) return;
              controller?.approach({ ...roads.locate(drives.drive, clock), state: 0 }, 14.5);
            }}
            onShowRoute={() => {
              follow(false);
              showRoute();
            }}
            onSelectPerson={visitPerson}
          />
        </InspectorPanel>
      )}
      {selection?.kind === "car_road" && (
        <InspectorPanel
          label="Selected road"
          title={<RoadTitle roads={roads} edge={selection.edge} />}
          headingRef={heading}
          onClose={close}
        >
          <RoadDetails
            roads={roads}
            playback={playback}
            edge={selection.edge}
            onTurn={(edge) => {
              select({ kind: "car_road", edge });
            }}
          />
        </InspectorPanel>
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
              encoding={encoding}
              following={following}
              onFollow={follow}
              onShowRoute={() => {
                follow(false);
                if (route) controller?.showArea(boundsOf(route), panelPadding(true));
              }}
              onSelect={visit}
              {...(selectedTrip.mode === "rail" && manifest
                ? {
                    onTestCancellation: () => {
                      const instanceId = formatTripInstanceId(
                        manifest.feedVersion,
                        "rail",
                        journey.trip,
                        journey.serviceDate,
                      );
                      scenarios.selectService(instanceId);
                      openView("scenarios");
                    },
                  }
                : {})}
            />
          ) : (
            <TimetableStatus playback={playback} modes={[selectedTrip.mode]} />
          )}
        </InspectorPanel>
      )}
      {impactInspecting && (
        <ImpactInspector
          impact={impact}
          encoding={encoding}
          headingRef={heading}
          personName={(person) =>
            impact.kind === "pilot" ? personTitle(Number(person)) : `Person ${person}`
          }
          onClose={() => {
            impact.selectOrigin(null);
            controller?.focus();
          }}
          onShowWay={() => {
            if (comparison) controller?.showArea(boundsOf(comparison), panelPadding(true));
          }}
          onShowRider={
            impact.kind === "pilot"
              ? (demandId) => {
                  scenarios.selectOutcome(demandId);
                  focusLater(heading);
                }
              : undefined
          }
        />
      )}
      {state.scenarios.open && scenarios.selectedOutcome && (
        <InspectorPanel
          label="Scenario rider comparison"
          title={personTitle(scenarios.selectedOutcome.demand.person)}
          headingRef={heading}
          onClose={() => {
            scenarios.selectOutcome(null);
            controller?.focus();
          }}
        >
          {impact.active && (
            <button
              type="button"
              className="text-button"
              onClick={() => {
                scenarios.selectOutcome(null);
              }}
            >
              ← Back to regional impact
            </button>
          )}
          <RiderDetails
            outcome={scenarios.selectedOutcome}
            encoding={encoding}
            onJumpToDivergence={(instantMs) => {
              playback.pause();
              playback.seek(instantMs);
            }}
            onShowComparison={() => {
              if (scenarios.comparison) {
                controller?.showArea(boundsOf(scenarios.comparison), panelPadding(true));
              }
            }}
            onViewResident={(personNumber) => {
              scenarios.selectOutcome(null);
              visitPerson(personNumber);
            }}
          />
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
          {(state.roads.open || drives.drive !== null) && (
            <>
              , © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>
            </>
          )}
        </span>
        <button
          type="button"
          onClick={() => {
            setSourcesOpen("sources");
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

      <ModelDialog
        population={population}
        catalog={catalog.data}
        open={modelOpen}
        onClose={() => {
          setModelOpen(false);
        }}
        walks={<WalkCoverage walks={walks} atlas={atlas.data} />}
      />
      <RoadsDialog
        roads={roads}
        catalog={catalog.data}
        open={roadsOpen}
        onClose={() => {
          setRoadsOpen(false);
        }}
      />
      <SourcesDialog
        playback={playback}
        lines={lineColors}
        theme={state.theme}
        open={sourcesOpen !== false}
        atColors={sourcesOpen === "colors"}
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

function ModelLabel({ population }: { population: Population }) {
  const modelled = usePopulation(population, (view) => view.day?.modelled);
  const fixture = usePopulation(population, (view) => view.manifest?.profile === "fixture");
  return (
    <span className="model-label">
      {fixture && "Test extract · "}
      <strong>
        {modelled === undefined
          ? "Population unavailable"
          : modelled
            ? "Modelled weekday"
            : "Day without a model"}
      </strong>{" "}
      · fictional residents
    </span>
  );
}

function ModelCurve({ population, theme }: { population: Population; theme: AppState["theme"] }) {
  const modelled = usePopulation(population, (view) => view.day?.modelled ?? false);
  const course = population.loaded?.course;
  return modelled && course ? <CourseCurve course={course} colors={palettes[theme]} /> : null;
}

function RoadsLabel({ roads, population }: { roads: Roads; population: Population }) {
  const peopleFailed = usePopulation(population, (view) => view.status === "failed");
  const run = useRoads(roads, (view) => view.run);
  const absent = useRoads(roads, (view) => view.status === "absent");
  const closed = useRoads(roads, (view) => view.closed);
  const failed = useRoads(roads, (view) => view.status === "failed");
  return (
    <span className="model-label">
      <strong>Simulated cars</strong> ·{" "}
      {failed || peopleFailed
        ? "not available"
        : absent
          ? "not part of this copy"
          : closed
            ? "nobody drives on this day"
            : RUN_LABEL[run]}
    </span>
  );
}

function RoadsCurve({ roads, population }: { roads: Roads; population: Population }) {
  // Re-renders with the state of the cars, which say whether the day has a model.
  const now = useRoads(roads, (view) => view.now !== null);
  useRoads(roads, (view) => view.run);
  usePopulation(population, (view) => view.status);
  return now && roads.course ? <CarCurve course={roads.course} /> : null;
}

/** For an element that the next render brings, after the one with the focus went away. */
function focusLater(target: { readonly current: HTMLElement | null }): void {
  setTimeout(() => target.current?.focus());
}

/** Everything the inspector for places describes. */
function isPlace(selection: Selection): selection is PlaceSelection {
  return !["trip", "person", "car", "car_road"].includes(selection.kind);
}

/** A commune with the places around it, where most of its trips start and end. */
function surroundings({ bbox: [west, south, east, north] }: Entity): BBox {
  const [x, y] = [0.13, 0.09];
  return [west - x, south - y, east + x, north + y];
}

function union(boxes: readonly BBox[]): BBox {
  return [
    Math.min(...boxes.map((box) => box[0])),
    Math.min(...boxes.map((box) => box[1])),
    Math.max(...boxes.map((box) => box[2])),
    Math.max(...boxes.map((box) => box[3])),
  ];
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
            : `${
                failed.includes("roads")
                  ? "Roads of the simulated cars"
                  : failed.includes("mobility")
                    ? "Rail, stations and roads"
                    : failed.includes("streets")
                      ? "Streets and paths"
                      : "Water, land cover and place names"
              } could not be loaded.`}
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
