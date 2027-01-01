import { useSyncExternalStore } from "react";
import type { Buildings, BuildingStatus } from "../model";

export const useBuildings = (buildings: Buildings): BuildingStatus =>
  useSyncExternalStore(buildings.subscribe, buildings.status);
