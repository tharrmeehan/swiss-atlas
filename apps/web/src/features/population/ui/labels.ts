import type { Atlas } from "../../../domain/atlas";
import {
  ACTIVITIES,
  ROLES,
  type Activity,
  type Entity,
  type Role,
} from "../../../domain/contracts";
import { formatCount } from "../../../domain/format";
import { WEIGHT_UNIT, type PopulationRecords } from "../data/records";
import type { ModelDay } from "../engine/day";
import type { Person } from "../engine/person";

export const STATE_NAMES: readonly string[] = [
  "At home",
  "At work",
  "In education",
  "On errands",
  "At leisure",
  "On the way",
];

const PURPOSE: Record<Activity, string> = {
  home: "Way home",
  work: "Work",
  education: "Education",
  errand: "Errands",
  leisure: "Leisure",
};
export const purposeName = (index: number): string => PURPOSE[ACTIVITIES[index] ?? "home"];

const ROLE: Record<Role, string> = {
  young_child: "Young child",
  pupil: "Pupil",
  student: "In education",
  working_student: "Works and studies",
  commuter: "Commutes to work",
  other_worker: "Works at home or without a fixed place",
  not_working: "Not working and not in education",
};
export const roleName = (index: number): string => ROLE[ROLES[index] ?? "not_working"];

/** People from a sum of weights. The model is a sample, so single digits would mean nothing. */
export function formatPeople(weight: number): string {
  const people = weight / WEIGHT_UNIT;
  return formatCount(people >= 1000 ? Math.round(people / 10) * 10 : Math.round(people));
}

export const minuteText = (minute: number): string =>
  `${String(Math.floor(minute / 60) % 24).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

/** Never a name: these residents do not exist. */
export const personTitle = (person: number): string => `Synth-${String(person).padStart(6, "0")}`;

/** The commune of a zone, if the source names one. */
export function zoneEntity(
  records: PopulationRecords,
  atlas: Atlas | null,
  zone: number,
): Entity | undefined {
  return zone < records.communes
    ? atlas?.get(`municipality:${records.zone.number[zone]}`)
    : undefined;
}

export function zoneName(records: PopulationRecords, atlas: Atlas | null, zone: number): string {
  const entity = zoneEntity(records, atlas, zone);
  if (entity) return entity.name;
  if (zone < records.communes) return `Commune ${records.zone.number[zone]}`;
  if (zone === records.zones - 1) return "a place the source does not name";
  const canton = atlas?.get(`canton:${zone - records.communes + 1}`)?.name;
  return `an unnamed commune${canton ? ` in canton ${canton}` : ""}`;
}

export function summary({ age, role }: Person, ages: readonly string[]): string {
  return `${roleName(role)}, aged ${ages[age] ?? "unknown"}`;
}

export function dayText(day: ModelDay): string {
  if (day.modelled) return `Modelled weekday, ${minuteText(day.minute)}`;
  return day.reason === "weekend"
    ? "No model for Saturdays and Sundays"
    : "No model for public holidays";
}
