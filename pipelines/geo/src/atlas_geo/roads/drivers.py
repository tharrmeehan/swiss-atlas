"""Which tours of the population are driven, by whom and with which car.

A tour is everything between leaving home and coming back. It is driven as a whole or not at all, so
that nobody is left somewhere without a car.
"""

from dataclasses import dataclass
from typing import Any

import numba
import numpy as np

from atlas_geo.population.activities import Schedule
from atlas_geo.population.config import HOME, WORK
from atlas_geo.population.draws import uniform
from atlas_geo.population.households import Population
from atlas_geo.population.targets import Targets
from atlas_geo.population.zones import Zones
from atlas_geo.roads.anchors import Anchors
from atlas_geo.roads.config import Assumptions
from atlas_geo.roads.search import Points
from atlas_geo.roads.survey import Survey

ADULT_BANDS = 1
_ROUNDS = 60
# A margin can only move a share this much per round.
_STEP = 1.5
_REACH = (0.05, 200.0)


@dataclass(frozen=True)
class Trips:
    """The trips of the residents of the region, in the order of the population."""

    # Row in the plan of the whole population.
    row: Any
    person: Any
    # Which trip of the person's day it is.
    number: Any
    tour: Any
    origin: Points
    target: Points
    # Zone a trip starts in, and the one it leads to.
    origin_zone: Any
    zone: Any
    activity: Any
    # Straight line between both ends in metres.
    straight: Any
    # Minutes of the plan.
    departure: Any
    arrival: Any


@dataclass(frozen=True)
class Drives:
    """Trips that are driven, in the order of `Trips`."""

    row: Any
    # Number of the car within its household.
    car: Any
    household: Any
    cars_of_household: Any
    counts: dict[str, Any]
    fit: list[tuple[str, str, float, float]]


def trips(
    people: Population, schedule: Schedule, inside: Any, anchors: Anchors, middle: Any, seed: int
) -> Trips:
    """`inside` tells for every zone, named or not, whether it belongs to the region, and `middle`
    is the position of every segment."""
    person = np.repeat(np.arange(len(schedule.first) - 1, dtype=np.int32), np.diff(schedule.first))
    row = np.flatnonzero(inside[people.zone[person]])
    person = person[row]
    number = (row - schedule.first[person]).astype(np.int8)
    activity = schedule.activity[row].astype(np.int8)
    zone = schedule.zone[row]
    starts = (number == 0) | np.r_[True, activity[:-1] == HOME]

    home = _homes(people, inside, anchors, seed)
    zones = len(anchors.first) - 1
    segment = np.full(len(row), -1, np.int32)
    share = np.zeros(len(row), np.int16)

    def put(rows: Any, points: Points) -> None:
        segment[rows], share[rows] = points.segment, points.share

    at_home = np.flatnonzero(activity == HOME)
    put(at_home, home[people.household[person[at_home]]])
    named = zone < zones
    # Workplaces belong to a person for the whole day. Every other outing has a place of its own.
    rows = np.flatnonzero(named & (activity == WORK))
    put(rows, anchors.draw(seed, "roads/work", zone[rows], people.key[person[rows]], zone[rows]))
    rows = np.flatnonzero(named & (activity != WORK) & (activity != HOME))
    put(rows, anchors.draw(seed, "roads/other", zone[rows], people.key[person[rows]], number[rows]))
    target = Points(segment, share)
    # A trip starts where the one before ended, and the first one at home.
    first = number == 0
    begin = home[people.household[person]]
    origin = Points(
        np.where(first, begin.segment, np.r_[np.int32(-1), segment[:-1]]).astype(np.int32),
        np.where(first, begin.share, np.r_[np.int16(0), share[:-1]]).astype(np.int16),
    )
    away = middle[origin.segment] - middle[target.segment]
    departure = schedule.departure[row]
    return Trips(
        row=row,
        person=person,
        number=number,
        tour=np.cumsum(starts, dtype=np.int32) - 1,
        origin=origin,
        target=target,
        origin_zone=np.where(first, people.zone[person], np.r_[0, zone[:-1]]).astype(np.int16),
        zone=zone.astype(np.int16),
        activity=activity,
        straight=np.hypot(away[:, 0], away[:, 1]).astype(np.float32),
        departure=departure,
        arrival=departure + schedule.minutes[row],
    )


def _homes(people: Population, inside: Any, anchors: Anchors, seed: int) -> Points:
    """A place per household. Segment -1 outside the region."""
    local = np.flatnonzero(inside[people.household_zone])
    key = people.key[people.household_first[:-1][local]]
    found = anchors.draw(seed, "roads/home", people.household_zone[local], key)
    segment = np.full(len(people.household_size), -1, np.int32)
    share = np.zeros(len(segment), np.int16)
    segment[local], share[local] = found.segment, found.share
    return Points(segment, share)


# --- cars -----------------------------------------------------------------------------------------


def own(people: Population, zones: Zones, cars: Any, assumptions: Assumptions, seed: int) -> Any:
    """Cars per household, so that every commune has as many as are registered there.

    Every household could have one car per resident aged 15 and over. Each of these possible cars
    gets a random rank, worse for a second and third one, and the best ones of a commune are real.
    """
    grown = np.bincount(people.household, people.age >= ADULT_BANDS, len(people.household_size))
    possible = np.minimum(grown, assumptions.most_cars_per_household).astype(np.int64)
    household = np.repeat(np.arange(len(possible)), possible)
    nth = np.arange(len(household)) - np.repeat(np.r_[0, np.cumsum(possible)][:-1], possible)
    key = people.key[people.household_first[:-1][household]]
    # The first car of a household with two grown-ups is likelier than the one of a single person.
    ease = np.where(possible[household] > 1, 1.0, assumptions.second_car_reluctance / 1.6)
    rank = -np.log(1 - uniform(seed, "roads/car", key, nth)) * ease
    rank *= assumptions.second_car_reluctance**nth
    zone = people.household_zone[household]
    order = np.lexsort((rank, zone))
    first = np.searchsorted(zone[order], np.arange(zones.communes + 1))
    place = np.arange(len(order)) - np.repeat(first[:-1], np.diff(first))
    real = order[place < cars[zone[order]]]
    return np.bincount(household[real], minlength=len(possible)).astype(np.int8)


# --- choice ---------------------------------------------------------------------------------------


@numba.njit(cache=True)
def reserve(household, leaves, returns, wanted, cars):  # type: ignore[no-untyped-def]
    """Number of the household's car per tour, or -1 if none is there or none is wanted.

    Tours come sorted by household and departure. Whoever leaves first takes the first car that is
    there. A car that comes back in a minute can leave again in the same minute.
    """
    given = np.full(len(household), np.int8(-1), np.int8)
    back = np.zeros(8, np.int64)
    before = -1
    for row in range(len(household)):
        if household[row] != before:
            before = household[row]
            back[:] = 0
        if not wanted[row]:
            continue
        for car in range(cars[before]):
            if back[car] <= leaves[row]:
                given[row] = car
                back[car] = returns[row]
                break
    return given


def choose(
    trips: Trips,
    people: Population,
    zones: Zones,
    targets: Targets,
    survey: Survey,
    inside: Any,
    loss: Any,
    assumptions: Assumptions,
    seed: int,
) -> Drives:
    """`loss` has the minutes that the average drive to or from each zone loses in jams.

    Fit the chance to take the car to every published margin at once, then draw.

    The chance of a tour is a product: one factor for its purpose, the driver's age, the region and
    the kind of commune, `d / (d + reach)` for its distance, and one for the jams it leads to. After
    each round, every factor is moved by how far its group is from the survey. All margins see the
    same drives. With the whole correction each, the fit comes close quickly but can swing around
    the survey, so the last rounds share one correction (generalised iterative scaling). Cars that
    are away are part of every round, so the fit is one of drives that really happen.
    """
    count = int(trips.tour[-1]) + 1
    first = np.searchsorted(trips.tour, np.arange(count + 1))
    size = np.diff(first)
    owner = trips.person[first[:-1]]
    household = people.household[owner]
    cars = own(people, zones, survey.cars, assumptions, seed)

    usable = np.minimum.reduceat(
        (trips.origin.segment >= 0) & (trips.target.segment >= 0), first[:-1]
    )
    far = np.maximum.reduceat(trips.straight, first[:-1]) * assumptions.straight_line_detour
    length = np.add.reduceat(trips.straight.astype(np.float64), first[:-1])
    length *= assumptions.straight_line_detour / 1000
    # A tour counts as what it begins with: an errand on the way from work is part of the commute.
    purpose = trips.activity[first[:-1]].astype(np.int64)
    age = people.age[owner]
    grown = (age > ADULT_BANDS) | (
        (age == ADULT_BANDS)
        & (uniform(seed, "roads/adult", people.key[owner]) < assumptions.adults_among_15_to_24)
    )
    able = usable & grown & (cars[household] > 0) & (far >= assumptions.least_distance_m)
    rows = np.flatnonzero(able)
    leaves, returns = trips.departure[first[:-1]][rows], trips.arrival[first[1:] - 1][rows]
    rows = rows[np.lexsort((rows, leaves, household[rows]))]
    leaves, returns = trips.departure[first[:-1]][rows], trips.arrival[first[1:] - 1][rows]

    zone = people.zone[owner[rows]]
    groups = {
        "purpose": purpose[rows],
        "age": age[rows],
        "commune": survey.commune_type[zone],
        "region": survey.region[zone],
    }
    wanted = _wanted(people, targets, survey, inside)
    weight, km = size[rows].astype(np.float64), length[rows]
    distance = far[rows] / 1000
    lost = np.maximum(loss[trips.origin_zone], loss[trips.zone])
    lost = np.maximum.reduceat(lost, first[:-1])[rows]
    bearable = np.exp(-assumptions.aversion_per_minute * lost)
    # The same draw at every stage: only those change their mind for whom something has changed.
    draw = uniform(seed, "roads/drives", people.key[owner[rows]], trips.number[first[:-1]][rows])
    factor = {name: np.ones(len(goal)) for name, goal in wanted.items()}
    factor["purpose"][:] = 0.7
    reach = np.full(len(wanted["purpose"]), 3.0)
    given = np.empty(0)
    for part in np.linspace(1, 1 / len(wanted), _ROUNDS):
        chance = distance / (distance + reach[groups["purpose"]]) * bearable
        for name, group in groups.items():
            chance = chance * factor[name][group]
        given = reserve(
            household[rows], leaves, returns, draw < np.minimum(chance, assumptions.most_likely),
            cars,
        )  # fmt: skip
        driven = given >= 0
        for name, goal in wanted.items():
            now = np.bincount(groups[name][driven], weight[driven], len(goal))
            change = np.divide(goal, now, out=np.ones(len(goal)), where=(now > 0) & (goal > 0))
            factor[name] *= np.clip(change, 1 / _STEP, _STEP) ** part
        drives = np.bincount(groups["purpose"][driven], weight[driven], len(reach))
        driven_km = np.bincount(groups["purpose"][driven], km[driven], len(reach))
        mean = np.divide(driven_km, drives, out=np.zeros(len(reach)), where=drives > 0)
        goal_km = np.divide(
            survey.km_by_purpose, survey.by_purpose, out=np.zeros(len(reach)),
            where=survey.by_purpose > 0,
        )  # fmt: skip
        ratio = np.divide(goal_km, mean, out=np.ones(len(reach)), where=mean > 0)
        reach = np.clip(reach * np.clip(ratio, 0.5, 2) ** 2, *_REACH)

    tour = rows[given >= 0]
    car = np.full(count, -1, np.int8)
    car[tour] = given[given >= 0]
    row = np.flatnonzero(car[trips.tour] >= 0)
    labels = {
        "purpose": ("home", "work", "education", "errand", "leisure"),
        "age": tuple(map(str, range(len(survey.by_age)))),
        "commune": ("urban", "intermediate", "rural"),
        "region": tuple(str(number + 1) for number in range(len(survey.by_region))),
    }
    fit = []
    for name, goal in wanted.items():
        now = np.bincount(groups[name][given >= 0], weight[given >= 0], len(goal))
        fit += [
            (name, label, float(have), float(want))
            for label, have, want in zip(labels[name], now, goal, strict=True)
            if want > 0
        ]
    owners = np.bincount(cars[np.flatnonzero(inside[people.household_zone])], minlength=5)
    return Drives(
        row=row,
        car=car[trips.tour[row]],
        household=household[trips.tour[row]],
        cars_of_household=cars,
        counts={
            "trips": len(trips.row),
            "tours": count,
            "tours_that_could_be_driven": len(rows),
            "tours_driven": len(tour),
            "drives": len(row),
            "drivers": len(np.unique(owner[tour])),
            "cars": int((owners * np.arange(len(owners))).sum()),
            "cars_driven": len(np.unique(household[tour] * 8 + car[tour])),
            "households_with_a_car": round(float(owners[1:].sum() / owners.sum()), 4),
            "households_with_two_cars": round(float(owners[2:].sum() / owners.sum()), 4),
            "reach_km": [round(float(value), 2) for value in reach],
        },
        fit=fit,
    )


def _wanted(people: Population, targets: Targets, survey: Survey, inside: Any) -> dict[str, Any]:
    """Drives per group. All margins are brought to the same total, the one of the purposes."""
    local = inside[people.zone]
    residents = np.bincount(people.zone[local], minlength=len(survey.region)).astype(float)
    children = np.bincount(
        people.zone[local & (people.age == 0)], minlength=len(survey.region)
    ).astype(float)
    # The survey begins at the age of 6.
    residents -= children * (1 - targets.school_age + targets.kindergarten_age)
    total = survey.drives * residents.sum()

    def shares(rate: Any, of: Any) -> Any:
        amount = rate * of
        return amount / amount.sum() * total

    return {
        "purpose": shares(survey.by_purpose, 1.0),
        "age": shares(survey.by_age, np.bincount(people.age[local], minlength=len(survey.by_age))),
        "commune": shares(
            survey.by_type,
            np.bincount(survey.commune_type, residents, len(survey.by_type)),
        ),
        "region": shares(
            survey.by_region, np.bincount(survey.region, residents, len(survey.by_region))
        ),
    }


def losses(trips: Trips, rows: Any, waited: Any, before: Any, longest_min: float) -> Any:
    """Minutes the average drive from or to each zone waits, half from memory after the first time.

    A few drives say little about a small commune, so its value starts from none.
    """
    minutes = np.minimum(waited / 60_000, 4 * longest_min)
    zones = np.r_[trips.origin_zone[rows], trips.zone[rows]].astype(np.int64)
    total = np.bincount(zones, np.r_[minutes, minutes], len(before))
    count = np.bincount(zones, minlength=len(before))
    now = np.minimum(total / (count + 50), longest_min)
    return (before + now) / 2 if before.any() else now
