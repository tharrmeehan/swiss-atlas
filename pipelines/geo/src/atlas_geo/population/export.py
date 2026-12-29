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

SCHEMA_VERSION = "1.0"
DEGREE = 100_000


def write(
    zones: Zones,
    targets: Targets,
    population: Population,
    role: Any,
    places: Places,
    schedule: Schedule,
    build_id: str,
    target: Path,
) -> None:
    """Households are sorted by commune, people by household and trips by person.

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
