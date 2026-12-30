"""Writes the records of the model for the browser. The reader is `features/population/data`."""

from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np

from atlas_geo.columns import Columns
from atlas_geo.geometry import LV95, to_wgs84
from atlas_geo.population.activities import Schedule
from atlas_geo.population.destinations import Places
from atlas_geo.population.households import Population
from atlas_geo.population.targets import Targets
from atlas_geo.population.zones import CANTONS, Zones

SCHEMA_VERSION = "2.0"
DEGREE = 100_000


def write_people(
    communes: int,
    population: Population,
    role: Any,
    places: Places,
    schedule: Schedule,
    driven: Any,
    build_id: str,
    target: Path,
) -> tuple[list[int], list[int]]:
    """Everybody, one file member per commune, so that a reader can fetch a single commune.

    Returns where each member begins, and the number of the first person in it. Both have one entry
    more than there are communes. Columns mean the same as in `population.bin`. `driven` tells for
    each trip whether it is made by car.
    """
    household = np.searchsorted(population.household_zone, np.arange(communes + 1))
    person = population.household_first[household]
    trip = schedule.first[person]
    offsets = [0]
    with target.open("wb") as out:
        for zone in range(communes):
            of = slice(person[zone], person[zone + 1])
            made = slice(trip[zone], trip[zone + 1])
            columns = Columns()
            size = population.household_size[household[zone] : household[zone + 1]]
            columns.add("householdSize", size, np.uint8)
            columns.add("personAge", population.age[of], np.uint8)
            columns.add("personRole", role[of], np.uint8)
            columns.add("personWork", places.work[of], np.int16)
            columns.add("personEducation", places.education[of], np.int16)
            trips = np.diff(schedule.first[person[zone] : person[zone + 1] + 1])
            columns.add("personTrips", trips, np.uint8)
            columns.add("tripDeparture", schedule.departure[made], np.uint16)
            columns.add("tripMinutes", schedule.minutes[made], np.uint16)
            columns.add("tripZone", schedule.zone[made], np.uint16)
            columns.add("tripActivity", schedule.activity[made], np.uint8)
            columns.add("tripPurpose", schedule.purpose[made], np.uint8)
            columns.add("tripDriven", driven[made], np.uint8)
            member = columns.pack(
                {"schemaVersion": SCHEMA_VERSION, "buildId": build_id, "zone": zone}
            )
            out.write(member)
            offsets.append(offsets[-1] + len(member))
    return offsets, person.tolist()


def write(
    zones: Zones,
    targets: Targets,
    population: Population,
    role: Any,
    places: Places,
    schedule: Schedule,
    person: Any,
    build_id: str,
    target: Path,
) -> None:
    """`person` is the number of everybody in the whole model, which `people.bin` counts by.

    Households are sorted by commune, people by household and trips by person.

    Each level therefore only stores how many entries it owns. The origin of a trip is where the
    one before ended, so it is not stored either.
    """
    columns = Columns()
    points = gpd.GeoDataFrame(geometry=gpd.points_from_xy(*zones.centre.T), crs=LV95)
    degrees = to_wgs84(points).geometry
    columns.add("zoneNumber", zones.bfs, np.uint16)
    columns.add("zoneLon", (degrees.x.to_numpy() * DEGREE).round(), np.int32)
    columns.add("zoneLat", (degrees.y.to_numpy() * DEGREE).round(), np.int32)
    columns.add("zoneResidents", targets.residents, np.uint32)
    columns.add("zoneHouseholds", targets.total_households, np.uint32)
    counts = np.bincount(population.household_zone, minlength=zones.communes)
    columns.add("zoneRecords", counts, np.uint16)
    columns.add("householdSize", population.household_size, np.uint8)
    columns.add("householdWeight", population.household_weight, np.uint32)
    columns.add("householdPerson", person[population.household_first[:-1]], np.uint32, delta=True)
    columns.add("personAge", population.age, np.uint8)
    columns.add("personRole", role, np.uint8)
    # A primary destination can exist even on a day without attendance. -1 means not applicable.
    columns.add("personWork", places.work, np.int16)
    columns.add("personEducation", places.education, np.int16)
    columns.add("personTrips", np.diff(schedule.first), np.uint8)
    columns.add("tripDeparture", schedule.departure, np.uint16)
    columns.add("tripMinutes", schedule.minutes, np.uint16)
    columns.add("tripZone", schedule.zone, np.uint16)
    columns.add("tripActivity", schedule.activity, np.uint8)
    columns.add("tripPurpose", schedule.purpose, np.uint8)
    columns.write(
        target,
        {
            "schemaVersion": SCHEMA_VERSION,
            "buildId": build_id,
            # Zones after the communes: one unnamed commune per canton, then anywhere else.
            "unnamedCantons": CANTONS,
        },
    )
