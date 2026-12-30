"""Published figures about cars and drivers, brought to the communes and ages of the model."""

from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from atlas_geo.adapters import statistics
from atlas_geo.population.config import CHANGES, EDUCATION, ERRAND, LEISURE, WORK
from atlas_geo.population.zones import Zones

DRIVERS = "mzmv.car-drivers"
CARS = "bfs.cars"
TYPES = "bfs.commune-types"
DATASETS = [DRIVERS, CARS, TYPES]

COMMUNE_TYPES = ("urban", "intermediate", "rural")
REGIONS = 7
# What the model calls an errand, in the words of the survey.
PURPOSES: dict[int, tuple[str, ...]] = {
    WORK: ("work",),
    EDUCATION: ("education",),
    ERRAND: ("shopping", "escort", "business", "other"),
    LEISURE: ("leisure",),
}


@dataclass(frozen=True)
class Survey:
    """Drives per resident aged 6 and over on a weekday, and private cars per commune."""

    drives: float
    km: float
    by_purpose: Any  # [activity]
    km_by_purpose: Any
    by_age: Any  # [age band]
    by_type: Any  # [commune type]
    by_region: Any  # [region]
    commune_type: Any  # [commune]
    region: Any
    cars: Any


def load(inputs: Mapping[str, Path], zones: Zones, adults_among_15_to_24: float) -> Survey:
    table = statistics.car_drivers(inputs[DRIVERS])
    weekday = table.loc["weekday"]
    # Only the purposes are published for weekdays. The other groups are raised alike.
    raised = weekday.loc["all", "drives"] / table.loc[("all_days", "all"), "drives"]
    age = table.loc["age", "drives"] * raised
    by_age = [
        0.0,
        age["18-24"] * adults_among_15_to_24,
        age["25-44"],
        age["25-44"],
        age["45-64"],
        age["45-64"],
        age["65-79"],
        # Half of the class from 75 to 84 belongs to each class of the survey.
        (age["65-79"] + age["80+"]) / 2,
        age["80+"],
    ]
    purposes = np.zeros((2, max(PURPOSES) + 1))
    for activity, names in PURPOSES.items():
        purposes[0, activity] = weekday.loc[list(names), "drives"].sum()
        purposes[1, activity] = weekday.loc[list(names), "km"].sum()

    types = statistics.commune_types(inputs[TYPES]).loc[zones.bfs]
    changes = statistics.commune_changes(inputs[CHANGES])
    cars = statistics.private_cars(inputs[CARS])
    cars.index = [changes.get(number, number) for number in cars.index]
    cars = cars.groupby(level=0).sum()
    if missing := set(zones.bfs) - set(cars.index):
        raise ValueError(f"communes without a number of cars: {sorted(missing)}")
    return Survey(
        drives=float(weekday.loc["all", "drives"]),
        km=float(weekday.loc["all", "km"]),
        by_purpose=purposes[0],
        km_by_purpose=purposes[1],
        by_age=np.array(by_age),
        by_type=(table.loc["commune", "drives"] * raised).loc[list(COMMUNE_TYPES)].to_numpy(),
        by_region=(table.loc["region", "drives"] * raised)
        .loc[[str(number) for number in range(1, REGIONS + 1)]]
        .to_numpy(),
        commune_type=np.array([COMMUNE_TYPES.index(name) for name in types["type"]]),
        region=types["region"].to_numpy() - 1,
        cars=cars.loc[zones.bfs].to_numpy(),
    )
