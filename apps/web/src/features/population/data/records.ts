/**
 * The fictional population, ready for the engine. The writer is
 * `pipelines/geo/src/atlas_geo/population/export.py`.
 *
 * Tables are nested by order: households of a commune, people of a household and trips of a person
 * lie next to each other. `first` arrays have one entry more than there are owners.
 */
import { z } from "zod";
import { readContainer } from "../../../domain/container";
import { ACTIVITIES, ROLES } from "../../../domain/contracts";
import { DataError } from "../../../domain/load";

export const recordsHeaderSchema = z.object({
  schemaVersion: z.literal("2.0"),
  buildId: z.string(),
  unnamedCantons: z.number().int(),
});

type Ints = ArrayLike<number>;

/** Weights are whole thousandths of a resident, so that sums are exact. */
export const WEIGHT_UNIT = 1000;
/** Codes of the activities: their positions in `ACTIVITIES`. */
export const HOME = 0;
export const WORK = 1;
export const EDUCATION = 2;

export type PopulationRecords = {
  readonly buildId: string;
  /**
   * Zones 0 to `communes` are communes. The next ones stand for a commune the source does not name,
   * one per canton, and the last one for a place without any information.
   */
  readonly communes: number;
  readonly zones: number;
  readonly zone: {
    /** Official commune number. */
    readonly number: Ints;
    readonly lon: Ints;
    readonly lat: Ints;
    /** Published residents and households, private households only. */
    readonly residents: Ints;
    readonly households: Ints;
    readonly firstHousehold: Uint32Array;
  };
  readonly household: {
    readonly count: number;
    readonly size: Ints;
    readonly weight: Ints;
    readonly firstPerson: Uint32Array;
    /** Number of the first member in the whole population. The others follow. */
    readonly number: Ints;
  };
  readonly person: {
    readonly count: number;
    readonly household: Uint32Array;
    readonly home: Uint16Array;
    readonly weight: Uint32Array;
    readonly age: Ints;
    readonly role: Ints;
    /** Primary zones, including on days off. -1 when the role does not apply. */
    readonly work: Ints;
    readonly education: Ints;
    readonly firstTrip: Uint32Array;
  };
  readonly trip: {
    readonly count: number;
    readonly person: Uint32Array;
    /** Minute of the day. */
    readonly departure: Ints;
    readonly minutes: Ints;
    readonly origin: Uint16Array;
    readonly destination: Ints;
    /** What is done at the destination, and what the way counts as. */
    readonly activity: Ints;
    readonly purpose: Ints;
  };
};

/** Everybody of one commune, without weights. Rows count from the start of the commune. */
export type CommuneRecords = {
  readonly zone: number;
  /** Number of the first person in the whole population. */
  readonly base: number;
  readonly householdSize: Ints;
  readonly firstPerson: Uint32Array;
  readonly household: Uint32Array;
  readonly age: Ints;
  readonly role: Ints;
  readonly work: Ints;
  readonly education: Ints;
  readonly firstTrip: Uint32Array;
  readonly departure: Ints;
  readonly minutes: Ints;
  readonly destination: Ints;
  readonly activity: Ints;
  readonly purpose: Ints;
  readonly driven: Ints;
};

const communeHeaderSchema = z.object({
  schemaVersion: z.literal("2.0"),
  buildId: z.string(),
  zone: z.number().int(),
});

export function parseCommune(
  buffer: ArrayBuffer,
  buildId: string,
  zone: number,
  base: number,
): CommuneRecords {
  const { header, column } = readContainer(buffer, communeHeaderSchema);
  if (header.buildId !== buildId || header.zone !== zone) {
    throw new DataError("the people of a commune belong to another build or place");
  }
  const householdSize = column("householdSize");
  const age = column("personAge");
  const firstPerson = starts(householdSize);
  const firstTrip = starts(column("personTrips"));
  const departure = column("tripDeparture");
  const people = [column("personRole"), column("personWork"), column("personEducation")] as const;
  const trips = [
    column("tripMinutes"),
    column("tripZone"),
    column("tripActivity"),
    column("tripPurpose"),
    column("tripDriven"),
  ] as const;
  if (
    firstPerson.at(-1) !== age.length ||
    firstTrip.length !== age.length + 1 ||
    firstTrip.at(-1) !== departure.length ||
    people.some((values) => values.length !== age.length) ||
    trips.some((values) => values.length !== departure.length)
  ) {
    throw new DataError("the people of a commune have tables that do not fit together");
  }
  const household = new Uint32Array(age.length);
  for (let row = 0; row < householdSize.length; row++) {
    household.fill(row, firstPerson[row], firstPerson[row + 1]);
  }
  const [role, work, education] = people;
  const [minutes, destination, activity, purpose, driven] = trips;
  return {
    zone,
    base,
    householdSize,
    firstPerson,
    household,
    age,
    role,
    work,
    education,
    firstTrip,
    departure,
    minutes,
    destination,
    activity,
    purpose,
    driven,
  };
}

export function parseRecords(buffer: ArrayBuffer): PopulationRecords {
  const { header, column } = readContainer(buffer, recordsHeaderSchema);
  const number = column("zoneNumber");
  const communes = number.length;
  const firstHousehold = starts(column("zoneRecords"));
  const size = column("householdSize");
  const householdWeight = column("householdWeight");
  const householdNumber = column("householdPerson");
  const firstPerson = starts(size);
  const age = column("personAge");
  const trips = column("personTrips");
  const firstTrip = starts(trips);
  const departure = column("tripDeparture");
  const destination = column("tripZone");
  const zones = communes + header.unnamedCantons + 1;
  const role = column("personRole");
  const work = column("personWork");
  const education = column("personEducation");
  const minutes = column("tripMinutes");
  const activity = column("tripActivity");
  const purpose = column("tripPurpose");
  const lon = column("zoneLon");
  const lat = column("zoneLat");
  const residents = column("zoneResidents");
  const households = column("zoneHouseholds");
  if (
    firstHousehold.length !== communes + 1 ||
    [lon, lat, residents, households].some((values) => values.length !== communes) ||
    size.length !== householdWeight.length ||
    size.length !== householdNumber.length ||
    [role, work, education, trips].some((values) => values.length !== age.length) ||
    [minutes, destination, activity, purpose].some(
      (values) => values.length !== departure.length,
    ) ||
    firstHousehold.at(-1) !== size.length ||
    firstPerson.at(-1) !== age.length ||
    firstTrip.at(-1) !== departure.length
  ) {
    throw new DataError("population file has tables that do not fit together");
  }

  const household = new Uint32Array(age.length);
  const home = new Uint16Array(age.length);
  const weight = new Uint32Array(age.length);
  for (let zone = 0; zone < communes; zone++) {
    for (let row = firstHousehold[zone]!; row < firstHousehold[zone + 1]!; row++) {
      if (!size[row] || !householdWeight[row]) throw new DataError("invalid household");
      for (let person = firstPerson[row]!; person < firstPerson[row + 1]!; person++) {
        household[person] = row;
        home[person] = zone;
        weight[person] = householdWeight[row]!;
      }
    }
  }
  const traveller = new Uint32Array(departure.length);
  const origin = new Uint16Array(departure.length);
  for (let person = 0; person < age.length; person++) {
    if (
      role[person]! >= ROLES.length ||
      work[person]! < -1 ||
      work[person]! >= zones ||
      education[person]! < -1 ||
      education[person]! >= zones
    )
      throw new DataError("invalid role or primary destination");
    let arrival = 0;
    let place = home[person]!;
    for (let trip = firstTrip[person]!; trip < firstTrip[person + 1]!; trip++) {
      if (
        departure[trip]! < arrival ||
        !minutes[trip] ||
        destination[trip]! >= zones ||
        activity[trip]! >= ACTIVITIES.length ||
        !purpose[trip] ||
        purpose[trip]! >= ACTIVITIES.length
      )
        throw new DataError("invalid trip in population file");
      arrival = departure[trip]! + minutes[trip]!;
      if (arrival >= 1440) throw new DataError("trip outside the modelled day");
      traveller[trip] = person;
      origin[trip] = place;
      place = destination[trip]!;
    }
  }
  return {
    buildId: header.buildId,
    communes,
    zones,
    zone: {
      number,
      lon,
      lat,
      residents,
      households,
      firstHousehold,
    },
    household: {
      count: size.length,
      size,
      weight: householdWeight,
      firstPerson,
      number: householdNumber,
    },
    person: {
      count: age.length,
      household,
      home,
      weight,
      age,
      role,
      work,
      education,
      firstTrip,
    },
    trip: {
      count: departure.length,
      person: traveller,
      departure,
      minutes,
      origin,
      destination,
      activity,
      purpose,
    },
  };
}

function starts(counts: Ints): Uint32Array {
  const first = new Uint32Array(counts.length + 1);
  for (let index = 0; index < counts.length; index++)
    first[index + 1] = first[index]! + counts[index]!;
  return first;
}
