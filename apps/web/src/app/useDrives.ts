import type { FeatureCollection } from "geojson";
import { useEffect, useMemo } from "react";
import type { Atlas } from "../domain/atlas";
import type { Selection } from "../domain/contracts";
import type { RoadStyle } from "../features/map/style";
import type { Playback } from "../features/mobility/playback";
import { degrees } from "../features/mobility/rendering/route";
import { useView } from "../features/mobility/ui/useView";
import type { Person } from "../features/population/engine/person";
import type { Roads } from "../features/roads/model";
import { driveFeatures, drivePoints } from "../features/roads/rendering/route";
import { useRoads } from "../features/roads/ui/useRoads";
import type { PopulationState, RoadsState } from "./state";

/** Steps in which the part of a route behind the car grows. More would only redraw more often. */
const STEPS = 50;

type Query = {
  roads: Roads;
  playback: Playback;
  atlas: Atlas | null;
  state: RoadsState;
  population: PopulationState;
  selection: Selection | null;
  /** The selected resident, in the view of the population. */
  person: Person | null;
};

export type Drives = {
  /** The selected car, or the one of the selected resident. */
  car: number | null;
  /** Whether the resident lives where drives are modelled. */
  resident: boolean;
  region: string;
  /** Route of the drive that is under way, comes next, or was the last one. */
  route: FeatureCollection | null;
  style: RoadStyle | null;
};

/** Keeps the cars in step with what is open and selected, and says what the map has to draw. */
export function useDrives(query: Query): Drives {
  const { roads, playback, atlas, state, population, selection, person } = query;
  const status = useRoads(roads, (view) => view.status);
  const manifest = useRoads(roads, (view) => view.manifest);
  const known = useRoads(roads, (view) => view.known);
  const queues = useRoads(roads, (view) => view.queues);
  // Changes when the routes of another part of the day arrive.
  const arrived = useRoads(
    roads,
    ({ files }) => Object.values(files).filter((state) => state === "ready").length,
  );

  const area = useMemo(() => manifest?.area ?? [], [manifest]);
  const home = person === null ? undefined : atlas?.get(roads.homeOf(person.person) ?? "");
  const resident =
    home !== undefined && (area.includes(home.id) || area.includes(home.parentId ?? ""));
  useEffect(() => {
    if (state.open || resident) roads.open();
    else if (person !== null) roads.prepare();
  }, [roads, state.open, resident, person]);
  useEffect(() => {
    roads.show({ open: state.open, cars: state.cars, use: state.use });
  }, [roads, state.open, state.cars, state.use]);
  useEffect(() => {
    // A resident has to be where the car is, so the choice also holds among the population.
    roads.setRun(state.open || population.open ? state.run : "free");
  }, [roads, state.open, population.open, state.run]);

  const car =
    status !== "ready"
      ? null
      : selection?.kind === "car" && state.open
        ? selection.car
        : person !== null && population.open
          ? roads.carOf(person.person)
          : null;
  useEffect(() => {
    roads.select(car);
  }, [roads, car]);

  const step = useView(playback, ({ instant }) => {
    const clock = roads.clock(instant);
    const journey = car === null ? null : roads.journeyAt(car, clock);
    if (journey === null) return null;
    const position = clock === null ? null : roads.locate(journey, clock);
    const metres = roads.records?.journeys.metres[journey] ?? 0;
    const done = position && metres > 0 ? position.metres / metres : 0;
    return `${journey}/${Math.round(done * STEPS)}`;
  });
  const [journey, done] = step?.split("/").map(Number) ?? [];
  const points = useMemo(() => {
    const { evaluator } = roads;
    return journey !== undefined && evaluator && arrived > 0 ? drivePoints(evaluator, journey) : [];
  }, [roads, journey, arrived]);
  const route = useMemo(
    () => (points.length > 1 ? driveFeatures(points, (done ?? 0) / STEPS) : null),
    [points, done],
  );

  const waiting = useMemo<FeatureCollection | null>(() => {
    const shapes = roads.records?.segments.shapes;
    if (!shapes || queues.length === 0) return null;
    return {
      type: "FeatureCollection",
      features: queues.map(({ edge, cars }) => {
        const start = shapes.first[edge >> 1] ?? 0;
        const end = (shapes.first[(edge >> 1) + 1] ?? 1) - 1;
        const at = edge & 1 ? start : end;
        return {
          type: "Feature",
          properties: { cars },
          geometry: { type: "Point", coordinates: degrees(shapes.x[at] ?? 0, shapes.y[at] ?? 0) },
        };
      }),
    };
  }, [roads, queues]);
  const selectedEdge = selection?.kind === "car_road" ? selection.edge : null;
  const style = useMemo<RoadStyle | null>(
    () => (state.open ? { use: state.use, known, area, selectedEdge, queues: waiting } : null),
    [state.open, state.use, known, area, selectedEdge, waiting],
  );
  const names = area.flatMap((id) => atlas?.get(id)?.name ?? []);
  return {
    car,
    resident,
    region: names.length > 0 ? names.join(", ").replace(/, ([^,]*)$/, " and $1") : "the region",
    route,
    style,
  };
}
