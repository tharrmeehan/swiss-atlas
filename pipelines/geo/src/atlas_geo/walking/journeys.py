"""Decides which trips of the population inside a commune are walks, and which way they take."""

from dataclasses import dataclass
from typing import Any

import numpy as np

from atlas_geo.population.activities import Schedule
from atlas_geo.population.config import EDUCATION, ERRAND, HOME, PUPIL, WORK
from atlas_geo.population.households import Population
from atlas_geo.walking.config import (
    NO_PLACE,
    TOO_FAR,
    TOO_NEAR,
    WALKED,
    Assumptions,
)
from atlas_geo.walking.graph import WalkNetwork, Ways, ways
from atlas_geo.walking.places import Places


@dataclass(frozen=True)
class Journeys:
    """Local trips of the residents of one commune, in the order of the population's trips."""

    trip: Any
    status: Any
    # Row of the way, or -1, and whether it is walked from its end to its start.
    way: Any
    backwards: Any
    # Only the ways that some trip takes.
    ways: Ways


def plan(
    zone: int,
    people: Population,
    role: Any,
    schedule: Schedule,
    places: Places,
    walk: WalkNetwork,
    assumptions: Assumptions,
    seed: int,
) -> Journeys:
    trip, origin, target = _ends(zone, people, role, schedule, places, seed)
    seconds = schedule.minutes[trip] * 60.0
    known = (origin >= 0) & (target >= 0)
    low, high = np.minimum(origin, target), np.maximum(origin, target)
    pairs, pair = np.unique(np.column_stack([low, high])[known], axis=0, return_inverse=True)
    pair = pair.reshape(-1)
    furthest = np.zeros(len(pairs))
    np.maximum.at(furthest, pair, seconds[known] * assumptions.fastest_m_per_s)
    found = ways(walk, pairs[:, 0], pairs[:, 1], furthest, assumptions)

    status = np.full(len(trip), NO_PLACE)
    speed = found.distance[pair] / seconds[known]
    status[known] = np.select(
        [speed > assumptions.fastest_m_per_s, speed < assumptions.slowest_m_per_s],
        [TOO_FAR, TOO_NEAR],
        WALKED,
    )
    row = np.full(len(trip), -1)
    row[known] = pair
    walked = status == WALKED
    used, way = np.unique(row[walked], return_inverse=True)
    row[:] = -1
    row[walked] = way.reshape(-1)
    return Journeys(
        trip=trip,
        status=status,
        way=row,
        backwards=walked & (origin > target),
        ways=_chosen(found, used),
    )


def _ends(
    zone: int, people: Population, role: Any, schedule: Schedule, places: Places, seed: int
) -> tuple[Any, Any, Any]:
    """Junctions at both ends of every trip inside the commune.

    The places of a day form a chain: a trip starts at the junction where the one before ended.
    Coming from another commune, the chain starts anew at the place that trip leads to.
    """
    person = np.flatnonzero(people.zone == zone)
    first = schedule.first[person]
    count = schedule.first[person + 1] - first
    owner = np.repeat(person, count)
    rows = np.repeat(first - np.r_[0, np.cumsum(count)[:-1]], count) + np.arange(count.sum())
    number = rows - np.repeat(first, count)

    key = people.key[owner]
    household = people.key[people.household_first[people.household[owner]]]
    home = places.built_up.draw(seed, "walk/home", household)
    activity = schedule.activity[rows]
    school = np.where(
        role[owner] == PUPIL,
        places.compulsory_school.draw(seed, "walk/school", key),
        places.later_school.draw(seed, "walk/school", key),
    )
    target = np.select(
        [activity == HOME, activity == WORK, activity == EDUCATION, activity == ERRAND],
        [
            home,
            places.built_up.draw(seed, "walk/work", key),
            school,
            places.built_up.draw(seed, "walk/errand", key, number),
        ],
        places.built_up.draw(seed, "walk/leisure", key, number),
    )
    is_first = number == 0
    origin = np.where(is_first, home, np.r_[-1, target[:-1]])
    before = np.where(is_first, zone, np.r_[-1, schedule.zone[rows][:-1]])
    local = (schedule.zone[rows] == zone) & (before == zone)
    return rows[local], origin[local], target[local]


def _chosen(found: Ways, rows: Any) -> Ways:
    first, lines = found.paths.first, found.paths.lines
    size = np.diff(first)[rows]
    keep = np.repeat(first[rows] - np.r_[0, np.cumsum(size)[:-1]], size) + np.arange(size.sum())
    return Ways(
        paths=type(found.paths)(np.r_[0, np.cumsum(size)], lines[keep], found.paths.found[rows]),
        start=found.start[rows],
        end=found.end[rows],
        distance=found.distance[rows],
    )
