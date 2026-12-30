/** Builds small invented populations in the published file layout, and an independent evaluator. */
import type { PopulationManifest } from "../../src/domain/contracts";
import { ACTIVITIES, ROLES } from "../../src/domain/contracts";
import { parseRecords, type PopulationRecords } from "../../src/features/population/data/records";
import { STATES, TRAVELLING } from "../../src/features/population/engine/presence";
import { encode } from "../mobility/feed";

/** [departure, minutes, zone, activity, purpose] */
export type SampleTrip = [number, number, number, number, number];
export type SamplePerson = {
  age?: number;
  role?: number;
  work?: number;
  education?: number;
  trips?: SampleTrip[];
};
export type SampleHousehold = {
  zone: number;
  weight: number;
  people: SamplePerson[];
  /** Number of the first member in the whole population. Without it, the sample is everybody. */
  number?: number;
};

export const BUILD = "testbuild";
export const [HOME, WORK, EDUCATION, ERRAND, LEISURE] = [0, 1, 2, 3, 4] as const;
/** Zürich, Winterthur and Bern, then an unnamed commune of canton 1 and 2, then anywhere else. */
export const COMMUNES = [261, 230, 351];
export const UNNAMED_ZURICH = 3;
export const NOWHERE = 5;

export function encodeSample(households: SampleHousehold[], build = BUILD): ArrayBuffer {
  const sorted = [...households].sort((a, b) => a.zone - b.zone);
  const people = sorted.flatMap((household) => household.people);
  const trips = people.flatMap((person) => person.trips ?? []);
  const perZone = (value: (household: SampleHousehold) => number) =>
    COMMUNES.map((_, zone) =>
      sorted.filter((h) => h.zone === zone).reduce((sum, h) => sum + value(h), 0),
    );
  return encode({ schemaVersion: "2.0", buildId: build, unnamedCantons: 2 }, [
    ["zoneNumber", "uint16", COMMUNES],
    ["zoneLon", "int32", [854_000, 873_000, 744_000]],
    ["zoneLat", "int32", [4_738_000, 4_750_000, 4_695_000]],
    ["zoneResidents", "uint32", perZone((h) => (h.weight * h.people.length) / 1000)],
    ["zoneHouseholds", "uint32", perZone((h) => h.weight / 1000)],
    ["zoneRecords", "uint16", perZone(() => 1)],
    ["householdSize", "uint8", sorted.map((h) => h.people.length)],
    ["householdWeight", "uint32", sorted.map((h) => h.weight)],
    [
      "householdPerson",
      "uint32",
      sorted.map(
        (h, row) =>
          h.number ?? sorted.slice(0, row).reduce((sum, { people }) => sum + people.length, 0),
      ),
    ],
    ["personAge", "uint8", people.map((person) => person.age ?? 3)],
    ["personRole", "uint8", people.map((person) => person.role ?? 6)],
    ["personWork", "int16", people.map((person) => person.work ?? -1)],
    ["personEducation", "int16", people.map((person) => person.education ?? -1)],
    ["personTrips", "uint8", people.map((person) => person.trips?.length ?? 0)],
    ["tripDeparture", "uint16", trips.map((trip) => trip[0])],
    ["tripMinutes", "uint16", trips.map((trip) => trip[1])],
    ["tripZone", "uint16", trips.map((trip) => trip[2])],
    ["tripActivity", "uint8", trips.map((trip) => trip[3])],
    ["tripPurpose", "uint8", trips.map((trip) => trip[4])],
  ]);
}

export const sample = (households: SampleHousehold[]): PopulationRecords =>
  parseRecords(encodeSample(households));

export const manifest: PopulationManifest = {
  schemaVersion: "1.0",
  path: "population.bin",
  modelVersion: "1.0",
  buildId: BUILD,
  seed: "7",
  classification: "synthetic",
  profile: "fixture",
  geographyDatasetId: "swisstopo.swissboundaries3d",
  geographyVersion: "2026-01",
  populationDate: "2024-12-31",
  excludedDates: ["2027-01-06"],
  modelledHouseholds: 150,
  modelledResidents: 200,
  modelledTrips: 300,
  householdRecords: 3,
  residentRecords: 4,
  tripRecords: 6,
  weightedTrips: 320,
  weightedResidents: 200,
  weightedHouseholds: 150,
  residentsInPrivateHouseholds: 200,
  officialResidents: 210,
  ages: ["0-14", "15-24", "25-34", "35-44"],
  roles: [...ROLES] as unknown as PopulationManifest["roles"],
  activities: [...ACTIVITIES] as unknown as PopulationManifest["activities"],
  datasetIds: ["bfs.households"],
  assumptions: [{ id: "detour", value: "1.3", note: "Ways are longer than straight lines." }],
  rules: ["Everybody is at home at midnight."],
  measures: [
    {
      id: "residents",
      group: "fitted",
      label: "Residents",
      unit: "people",
      model: 200,
      reference: 200,
      datasetId: "bfs.households",
      note: null,
    },
    {
      id: "jobs",
      group: "compared",
      label: "Wrong commune of work",
      unit: "percent",
      model: 7.24,
      reference: null,
      datasetId: "bfs.households",
      note: "Cannot agree fully",
    },
  ],
  profiles: [],
  checkpoints: [],
};

/** Walks through every trip of every person. Slow and simple on purpose. */
export function reference(records: PopulationRecords, minute: number) {
  const there = new Float64Array(records.zones * TRAVELLING);
  const residents = new Float64Array(records.communes * STATES);
  const { person, trip } = records;
  for (let row = 0; row < person.count; row++) {
    let state = HOME as number;
    let zone = person.home[row]!;
    for (let index = person.firstTrip[row]!; index < person.firstTrip[row + 1]!; index++) {
      if (minute < trip.departure[index]!) break;
      const onTheWay = minute < trip.departure[index]! + trip.minutes[index]!;
      state = onTheWay ? TRAVELLING : trip.activity[index]!;
      zone = trip.destination[index]!;
    }
    residents[person.home[row]! * STATES + state]! += person.weight[row]!;
    if (state !== TRAVELLING) there[zone * TRAVELLING + state]! += person.weight[row]!;
  }
  return { there, residents };
}
