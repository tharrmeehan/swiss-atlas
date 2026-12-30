import type { FeatureCollection } from "geojson";
import { useEffect, useMemo } from "react";
import type { Selection } from "../domain/contracts";
import type { RoadStyle } from "../features/map/style";
import type { Playback } from "../features/mobility/playback";
import { useView } from "../features/mobility/ui/useView";
import type { Person } from "../features/population/engine/person";
import type { Drive } from "../features/roads/engine/drive";
import type { PlannedDrive, Roads } from "../features/roads/model";
import { driveFeatures } from "../features/roads/rendering/route";
import { useRoads } from "../features/roads/ui/useRoads";
import type { PopulationState, RoadsState } from "./state";

/** Steps in which the part of a route behind the car grows. More would only redraw more often. */
const STEPS = 50;

type Query = {
  roads: Roads;
  playback: Playback;
  state: RoadsState;
  population: PopulationState;
  selection: Selection | null;
  /** The driver of the selected car, or the selected resident in the view of the population. */
  resident: Person | null;
};

export type Drives = {
  /** The drive that is under way, comes next, or was the last one, and its route if it is there. */
  planned: PlannedDrive | null;
  drive: Drive | null;
  route: FeatureCollection | null;
  style: RoadStyle | null;
};

/** Keeps the cars in step with what is open and selected, and says what the map has to draw. */
export function useDrives(query: Query): Drives {
  const { roads, playback, state, population, selection, resident } = query;
  const status = useRoads(roads, (view) => view.status);
  const manifest = useRoads(roads, (view) => view.manifest);
  const known = useRoads(roads, (view) => view.known);
  // Changes when a drive has arrived.
  const arrived = useRoads(roads, (view) => view.drives);

  const area = useMemo(() => manifest?.area ?? [], [manifest]);
  const chosen = selection?.kind === "person" || selection?.kind === "car";
  const drives = resident?.driven?.includes(true) ?? false;
  useEffect(() => {
    if (state.open || drives) roads.open();
    // The manifest says where to find somebody who is not in the sample on the map.
    else if (chosen || population.open) roads.prepare();
  }, [roads, state.open, population.open, chosen, drives]);
  useEffect(() => {
    roads.show({ open: state.open, cars: state.cars, measure: state.measure });
  }, [roads, state.open, state.cars, state.measure]);
  useEffect(() => {
    // A resident has to be where the car is, so the choice also holds among the population.
    roads.setRun(state.open || population.open ? state.run : "jams");
  }, [roads, state.open, population.open, state.run]);
  const driver = resident !== null && drives ? resident.person : null;
  useEffect(() => {
    roads.select(driver);
  }, [roads, driver]);

  const step = useView(playback, ({ instant }) => {
    if (!resident || status !== "ready") return null;
    const clock = roads.clock(instant);
    const planned = roads.driveAt(resident, clock);
    if (!planned) return null;
    const drive = roads.drive(resident.person, planned.trip);
    const total = drive?.metres.at(-1) ?? 0;
    const done =
      drive && clock !== null && total > 0 ? roads.locate(drive, clock).metres / total : 0;
    return `${planned.trip}/${Math.round(done * STEPS)}`;
  });
  const [trip, done] = step?.split("/").map(Number) ?? [];
  const planned = useMemo(
    () =>
      resident && trip !== undefined
        ? (roads.drivesOf(resident)?.find((candidate) => candidate.trip === trip) ?? null)
        : null,
    [roads, resident, trip],
  );
  const drive = useMemo(
    () =>
      resident && trip !== undefined && arrived >= 0 ? roads.drive(resident.person, trip) : null,
    [roads, resident, trip, arrived],
  );
  const route = useMemo(
    () => drive && driveFeatures(drive, ((drive.metres.at(-1) ?? 0) * (done ?? 0)) / STEPS),
    [drive, done],
  );
  const selectedEdge = selection?.kind === "car_road" ? selection.edge : null;
  const style = useMemo<RoadStyle | null>(
    () => (state.open && manifest ? { measure: state.measure, known, area, selectedEdge } : null),
    [state.open, state.measure, manifest, known, area, selectedEdge],
  );
  return { planned, drive, route, style };
}
