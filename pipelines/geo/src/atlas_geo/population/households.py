"""Fictional households and their members.

The sources give households by size and residents by age for every commune, and both combined for
the whole country. For a commune, the combination is published only with gaps. It is therefore
fitted from the national one, and what is published of it is kept aside to judge the result.
"""

from dataclasses import dataclass
from typing import Any

import numpy as np

from atlas_geo.adapters.statistics import AGE_BANDS, HOUSEHOLD_SIZES
from atlas_geo.population.config import Assumptions
from atlas_geo.population.draws import rounded, uniform
from atlas_geo.population.targets import Targets
from atlas_geo.population.zones import Zones
from atlas_geo.report import Report

CHILD, YOUTH = 0, 1
# Ages in the order in which they are likely to live with children, by index of the age class.
_PARENTS = (3, 4, 2, 5, 6, 7, 8)
_RANK = {age: rank for rank, age in enumerate(_PARENTS)}
# Weights are whole thousandths of a person, so sums in the browser are exact.
WEIGHT_UNIT = 1000
_FIT_ROUNDS = 500
_FIT_TOLERANCE = 1e-7


@dataclass(frozen=True)
class Population:
    """Records, not people: each stands for `weight` thousandths of a resident."""

    household_zone: Any
    household_size: Any
    household_weight: Any
    # First person of each household, with one entry more than there are households.
    household_first: Any
    household: Any
    zone: Any
    age: Any
    # Identifies a person independently of what else is built: commune, size, record, member.
    key: Any

    @property
    def weight(self) -> Any:
        return self.household_weight[self.household]


def fit_ages(targets: Targets) -> tuple[Any, float]:
    """Residents by [commune, age, size], from the national pattern and both margins.

    Returns the largest remaining difference as a share of the residents of a commune, too.
    Children under 15 living alone are left out: 373 of them are registered in the whole country.
    """
    seed = targets.national_persons.copy()
    seed[CHILD, 0] = 0
    sizes = _persons_by_size(targets)
    residents = sizes.sum(axis=1)
    ages = targets.persons_by_age
    ages = ages * (residents / ages.sum(axis=1))[:, None]
    fitted = np.broadcast_to(seed, (len(sizes), *seed.shape)).astype(float)
    error = np.inf
    for _ in range(_FIT_ROUNDS):
        fitted = fitted * _ratio(ages, fitted.sum(axis=2))[:, :, None]
        fitted = fitted * _ratio(sizes, fitted.sum(axis=1))[:, None, :]
        difference = np.abs(fitted.sum(axis=2) - ages).max(axis=1)
        error = float((difference / residents).max())
        if error < _FIT_TOLERANCE:
            break
    return fitted, error


def _persons_by_size(targets: Targets) -> Any:
    """Residents by household size. Their sum is the published number of residents.

    Stand-ins for suppressed cells can miss that number by a few people. All sizes are then scaled
    alike, which says nothing about the hidden cell.
    """
    people = targets.households * np.arange(1, len(HOUSEHOLD_SIZES) + 1)
    people[:, -1] = targets.persons_in_large_households
    return people * (targets.residents / people.sum(axis=1))[:, None]


def _ratio(wanted: Any, current: Any) -> Any:
    return np.divide(wanted, current, out=np.zeros_like(wanted), where=current > 0)


def generate(
    zones: Zones, targets: Targets, assumptions: Assumptions, seed: int, report: Report
) -> Population:
    fitted, error = fit_ages(targets)
    report.check(
        "ages and household sizes can be fitted together",
        error < 1e-3,
        f"largest difference {error:.2e} of the residents of a commune",
    )
    people = _persons_by_size(targets)
    household_zone: list[int] = []
    household_size: list[int] = []
    household_weight: list[int] = []
    members: list[int] = []
    keys: list[int] = []
    replaced = 0
    for zone, bfs in enumerate(zones.bfs):
        for column in range(len(HOUSEHOLD_SIZES)):
            real = targets.households[zone, column]
            if real <= 0:
                continue
            records = max(1, round(real / assumptions.households_per_record))
            sizes = _sizes(column, targets.persons_in_large_households[zone] / real, records)
            # One record per household stands for itself, not for 1.0002 people.
            single = assumptions.households_per_record == 1
            weight = (
                WEIGHT_UNIT if single else round(WEIGHT_UNIT * people[zone, column] / sum(sizes))
            )
            share = fitted[zone, :, column] / fitted[zone, :, column].sum()
            draw = float(uniform(seed, "ages", bfs, column))
            ages = rounded(share * sum(sizes), draw)
            homes, changed = assemble(ages, sizes)
            replaced += changed
            for record, home in enumerate(homes):
                household_zone.append(zone)
                household_size.append(len(home))
                household_weight.append(weight)
                members.extend(home)
                base = ((int(bfs) * 10 + column) * 1_000_000 + record) * 100
                keys.extend(base + member for member in range(len(home)))
    size = np.array(household_size)
    household = np.repeat(np.arange(len(size)), size)
    population = Population(
        household_zone=np.array(household_zone),
        household_size=size,
        household_weight=np.array(household_weight),
        household_first=np.r_[0, np.cumsum(size)],
        household=household,
        zone=np.array(household_zone)[household],
        age=np.array(members),
        key=np.array(keys),
    )
    weights = population.household_weight / WEIGHT_UNIT
    report.count(
        "population",
        household_records=len(size),
        resident_records=len(household),
        smallest_weight=round(float(weights.min()), 2),
        median_weight=round(float(np.median(weights)), 2),
        largest_weight=round(float(weights.max()), 2),
        # How many equally weighted records would be as informative.
        effective_household_records=round(float(weights.sum() ** 2 / (weights**2).sum())),
        children_replaced_by_adults=replaced,
    )
    report.check("weights are positive", bool((population.household_weight > 0).all()), "")
    return population


def _sizes(column: int, average: float, records: int) -> list[int]:
    """Members per household. Only the open class "six or more" needs an average."""
    if column < len(HOUSEHOLD_SIZES) - 1:
        return [column + 1] * records
    average = max(average, len(HOUSEHOLD_SIZES))
    total = max(round(average * records), len(HOUSEHOLD_SIZES) * records)
    small, larger = divmod(total, records)
    return [small + 1] * larger + [small] * (records - larger)


def assemble(ages: Any, sizes: list[int]) -> tuple[list[list[int]], int]:
    """Share people out among households of one size so that they make plausible homes.

    Every home gets a grown-up. Further grown-ups are spread evenly and live with someone of similar
    age. Homes with room for children go to people of the usual age of parents first, and among
    those, young people live with the older parents. Returns the number of children that had to be
    turned into adults because there were not enough grown-ups.
    """
    adults = [age for age in _PARENTS for _ in range(ages[age])]
    youths, children = int(ages[YOUTH]), int(ages[CHILD])
    replaced = max(0, len(sizes) - len(adults) - youths)
    children -= replaced
    adults = [_PARENTS[0]] * replaced + adults

    # Without enough adults, young people head the last homes.
    young_heads = max(0, len(sizes) - len(adults))
    youths -= young_heads
    grown = [1] * (len(sizes) - young_heads) + [0] * young_heads
    left = len(adults) - sum(grown)
    while left > 0:
        for home, size in enumerate(sizes):
            if left > 0 and 0 < grown[home] < size:
                grown[home] += 1
                left -= 1
    # Most room for children first; they take the grown-ups of parents' age.
    order = sorted(
        range(len(sizes)), key=lambda home: grown[home] - sizes[home] if grown[home] else 0
    )
    homes: list[list[int]] = [[] for _ in sizes]
    next_adult = 0
    for home in order:
        homes[home] = adults[next_adult : next_adult + grown[home]] or [YOUTH]
        next_adult += grown[home]
    pool = [YOUTH] * youths + [CHILD] * children
    taken = 0
    for home in sorted(range(len(sizes)), key=lambda home: (_seniority(homes[home][0]), home)):
        room = sizes[home] - len(homes[home])
        homes[home] = homes[home] + pool[taken : taken + room]
        taken += room
    return homes, replaced


def _seniority(head: int) -> int:
    """Homes headed by young people come first and take other young people, then older parents."""
    return -1 if head == YOUTH else len(AGE_BANDS) - head
