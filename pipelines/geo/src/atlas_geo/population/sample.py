"""Every fiftieth household of the model, for the totals and colours of the map.

The browser cannot hold nine million people at once. Those it does hold are people of the model,
with the same day, and stand for the others with a weight. Any single person is read from
`people.bin`.
"""

from dataclasses import replace
from typing import Any

import numpy as np

from atlas_geo.adapters.statistics import HOUSEHOLD_SIZES
from atlas_geo.population.activities import Schedule
from atlas_geo.population.destinations import Places
from atlas_geo.population.draws import uniform
from atlas_geo.population.households import Population


def rows(first: Any, chosen: Any) -> Any:
    """Members of the chosen groups, where group g owns the rows first[g]:first[g + 1]."""
    size = np.diff(first)[chosen]
    begin = np.r_[0, np.cumsum(size)][:-1]
    return np.repeat(np.asarray(first)[:-1][chosen] - begin, size) + np.arange(size.sum())


def draw(
    population: Population, places: Places, role: Any, schedule: Schedule, one_in: int, seed: int
) -> tuple[Population, Any, Places, Schedule, Any]:
    """The sampled part of everything, and the number of its people in the whole model.

    Within a commune and household size, households are taken at equal steps from a random start.
    Neighbouring records have similar ages, so the steps also keep the mix of ages.
    """
    size_class = np.minimum(population.household_size, len(HOUSEHOLD_SIZES)) - 1
    stratum = population.household_zone * len(HOUSEHOLD_SIZES) + size_class
    starts = np.flatnonzero(np.r_[True, stratum[1:] != stratum[:-1]])
    count = np.diff(np.r_[starts, len(stratum)])
    wanted = np.maximum(1, np.round(count / one_in).astype(np.int64))
    offset = uniform(seed, "sample", stratum[starts])
    order = np.arange(wanted.sum()) - np.repeat(np.r_[0, np.cumsum(wanted)][:-1], wanted)
    step = np.repeat(count / wanted, wanted)
    chosen = np.repeat(starts, wanted) + np.floor(
        (order + np.repeat(offset, wanted)) * step
    ).astype(np.int64)

    # A stratum keeps its number of people. Large households differ in size.
    group = np.repeat(np.arange(len(starts)), wanted)
    weights = population.household_weight * population.household_size
    total = np.add.reduceat(weights, starts)
    sampled = np.bincount(group, population.household_size[chosen])
    weight = np.round(total / sampled).astype(np.int64)[group]

    person = rows(population.household_first, chosen)
    trip = rows(schedule.first, person)
    size = population.household_size[chosen]
    smaller = Population(
        household_zone=population.household_zone[chosen],
        household_size=size,
        household_weight=weight,
        household_first=np.r_[0, np.cumsum(size)],
        household=np.repeat(np.arange(len(size)), size),
        zone=population.zone[person],
        age=population.age[person],
        key=population.key[person],
    )
    return (
        smaller,
        role[person],
        replace(places, work=places.work[person], education=places.education[person]),
        Schedule(
            np.r_[0, np.cumsum(np.diff(schedule.first)[person])],
            schedule.departure[trip],
            schedule.minutes[trip],
            schedule.zone[trip],
            schedule.activity[trip],
            schedule.purpose[trip],
        ),
        person,
    )
