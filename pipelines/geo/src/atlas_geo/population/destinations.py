"""Where people go: published commuter flows for work, a simple distance model for the rest."""

from dataclasses import dataclass
from typing import Any

import numpy as np

from atlas_geo.population.config import (
    COMMUTER,
    PUPIL,
    STUDENT,
    WORKING_STUDENT,
    Assumptions,
)
from atlas_geo.population.draws import stratified, uniform
from atlas_geo.population.households import Population
from atlas_geo.population.targets import Targets, WorkFlows
from atlas_geo.population.zones import CANTONS, Zones
from atlas_geo.report import Report

_YOUTH = 1
_BISECTIONS = 40


@dataclass(frozen=True)
class Places:
    """Zone per person, -1 where someone has none, and how to choose errands and leisure."""

    work: Any
    education: Any
    errand: Any  # cumulated shares [commune, commune]
    leisure: Any
    # Average way in km from a commune to any zone, also to those without a location.
    distance: Any  # [commune, zone]
    decay: dict[str, float]


def choose(
    zones: Zones,
    targets: Targets,
    flows: WorkFlows,
    population: Population,
    role: Any,
    assumptions: Assumptions,
    seed: int,
    report: Report,
) -> Places:
    weight = population.weight
    home = population.zone

    work = np.full(len(home), -1)
    commuting = np.isin(role, (COMMUTER, WORKING_STUDENT))
    position = _position(seed, "work", population, commuting)
    work[commuting] = _follow(flows, zones.communes, home[commuting], position)

    residents = np.bincount(home, weight, zones.communes)
    trips = targets.weekday_trips
    lengths = {
        name: float(trips.loc[name, "km_per_person"] / trips.loc[name, "trips_per_person"])
        for name in ("errand", "leisure")
    }
    decay = {name: _calibrate(zones, targets, residents, km) for name, km in lengths.items()}
    errand, leisure = (_cumulated(zones, targets, decay[name]) for name in ("errand", "leisure"))

    education = np.where(role == PUPIL, home, -1)
    studying = np.isin(role, (STUDENT, WORKING_STUDENT))
    position = _position(seed, "education", population, studying)
    schooling = targets.education_trips["km_per_trip"]
    for name, members in (
        ("16-20", studying & (population.age == _YOUTH)),
        ("21+", studying & (population.age != _YOUTH)),
    ):
        living = np.bincount(home[members], weight[members], zones.communes)
        if living.sum() == 0:
            continue
        decay[f"education {name}"] = _calibrate(zones, targets, living, float(schooling[name]))
        shares = _cumulated(zones, targets, decay[f"education {name}"])
        education[members] = pick(shares, home[members], position[members[studying]])

    report.count(
        "population_destinations",
        **{f"distance_decay_per_km {name}": round(value, 4) for name, value in decay.items()},
    )
    return Places(
        work, education, errand, leisure, _all_distances(zones, targets, assumptions), decay
    )


def _position(seed: int, step: str, population: Population, members: Any) -> Any:
    return stratified(
        uniform(seed, step, population.key[members]),
        population.zone[members],
        population.weight[members],
    )


def _follow(flows: WorkFlows, communes: int, home: Any, position: Any) -> Any:
    """Share the commuters of a commune out in the proportions of the published flows."""
    line = np.cumsum(flows.employees, dtype=float)
    first = np.searchsorted(flows.home, np.arange(communes + 1))
    before = np.r_[0.0, line][first]
    total = np.diff(before)
    row = np.searchsorted(line, before[home] + position * total[home], side="right")
    return flows.work[np.clip(row, first[home], first[home + 1] - 1)]


def _weights(zones: Zones, targets: Targets, decay: float) -> Any:
    return targets.service_jobs[None, :] * np.exp(-decay * zones.distance)


def _calibrate(zones: Zones, targets: Targets, living: Any, wanted_km: float) -> float:
    """Find how fast interest falls with distance, so that the average way has the right length."""
    low, high = 0.0, 3.0

    def average(decay: float) -> float:
        weights = _weights(zones, targets, decay)
        lengths = (weights * zones.distance).sum(axis=1) / weights.sum(axis=1)
        return float((lengths * living).sum() / living.sum())

    # A small build may have no places far enough away. Distance then plays no part.
    if average(low) <= wanted_km:
        return low
    for _ in range(_BISECTIONS):
        middle = (low + high) / 2
        low, high = (middle, high) if average(middle) > wanted_km else (low, middle)
    return (low + high) / 2


def _cumulated(zones: Zones, targets: Targets, decay: float) -> Any:
    line = np.cumsum(_weights(zones, targets, decay), axis=1)
    return line / line[:, -1:]


def pick(cumulated: Any, home: Any, position: Any) -> Any:
    """Destination for each person, by the cumulated shares of the home commune."""
    result = np.empty(len(home), dtype=int)
    order = np.argsort(home, kind="stable")
    for members in np.split(order, np.flatnonzero(np.diff(home[order])) + 1):
        if len(members):
            result[members] = np.searchsorted(
                cumulated[home[members[0]]], position[members], side="right"
            )
    return np.minimum(result, cumulated.shape[1] - 1)


def _all_distances(zones: Zones, targets: Targets, assumptions: Assumptions) -> Any:
    """Add columns for places without a location: the average way to the jobs of the canton."""
    result = np.full((zones.communes, zones.outside + 1), assumptions.unknown_distance_km)
    result[:, : zones.communes] = zones.distance
    for canton in range(1, CANTONS + 1):
        inside = zones.canton == canton
        if inside.any():
            jobs = targets.all_jobs[inside]
            result[:, zones.unnamed(canton)] = zones.distance[:, inside] @ jobs / jobs.sum()
    return result
