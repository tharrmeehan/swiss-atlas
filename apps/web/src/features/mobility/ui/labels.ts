import type { TransitMode } from "../../../domain/contracts";
import type { Route } from "../data/timetable";
import type { ServiceCalendar } from "../engine/time";

export const MODE_NAME: Record<TransitMode, { one: string; many: string }> = {
  rail: { one: "Train", many: "Trains" },
  tram: { one: "Tram or metro", many: "Trams and metro" },
  bus: { one: "Bus", many: "Buses" },
  ferry: { one: "Boat", many: "Boats" },
  cableway: { one: "Cableway or funicular", many: "Cableways and funiculars" },
};

/** `S14`, `IC 8`, or for services without a line name just the mode. */
export function routeLabel(route: Route, mode: TransitMode): string {
  return route.name || MODE_NAME[mode].one;
}

const pad = (value: number) => String(value).padStart(2, "0");

export function clockTime(calendar: ServiceCalendar, instant: number, seconds = false): string {
  const { hour, minute, second } = calendar.local(instant);
  return `${pad(hour)}:${pad(minute)}${seconds ? `:${pad(second)}` : ""}`;
}
