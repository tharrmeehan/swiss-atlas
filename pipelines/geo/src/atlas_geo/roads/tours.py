"""Which trips of the population are driven, by which car, and when it really leaves and arrives.

A tour is everything between leaving home and coming back. It is accepted as a whole or not at all,
so that a car always ends where it began and nobody is left somewhere without one.
"""

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from atlas_geo.population.activities import Schedule
from atlas_geo.population.config import HOME, WORK
from atlas_geo.population.draws import uniform
from atlas_geo.population.households import Population
from atlas_geo.roads import search
from atlas_geo.roads.anchors import Anchors
from atlas_geo.roads.config import (
    CAR_IN_USE,
    DRIVING,
    EDGE_OF_EXTRACT,
    LEAVES_AREA,
    NO_ANCHOR,
    NOT_ELIGIBLE,
    NOT_SELECTED,
    ON_FOOT,
    TOO_LATE,
    TOO_NEAR,
    UNREACHABLE,
    WALKS_TODAY,
    Assumptions,
)
from atlas_geo.roads.graph import RoadNetwork
from atlas_geo.roads.search import Points, Routes

MINUTE_MS = 60_000


@dataclass(frozen=True)
class Demand:
    """Every trip of the residents of the region, in the order of the population's trips."""

    trip: Any
    person: Any
    # Number of the tour among all of them. Trips of a tour follow each other.
    tour: Any
    origin_zone: Any
    # What a trip of the plan leads to, and which one of the day it is.
    zone: Any
    activity: Any
    number: Any
    # Minutes of the plan.
    departure: Any
    arrival: Any


@dataclass(frozen=True)
class Plan:
    """Outcome of every trip of `demand`, and a drive for each one that is driven."""

    demand: Demand
    status: Any
    # Rows of the demand that are driven, with their car and route. One row is one journey.
    row: Any
    car: Any
    routes: Routes
    # Household of every car.
    household: Any
    # Milliseconds since midnight of the model day.
    departure: Any
    arrival: Any
    planned_arrival: Any
    counts: dict[str, Any]


def demand(people: Population, schedule: Schedule, inside: Any) -> Demand:
    """`inside` tells for every zone, named or not, whether it belongs to the region."""
    trip = np.flatnonzero(inside[people.zone[schedule.person]])
    person = schedule.person[trip]
    number = trip - schedule.first[person]
    activity = schedule.activity[trip]
    zone = schedule.zone[trip]
    starts = (number == 0) | np.r_[True, activity[:-1] == HOME]
    return Demand(
        trip=trip,
        person=person,
        tour=np.cumsum(starts) - 1,
        origin_zone=np.where(number == 0, people.zone[person], np.r_[-1, zone[:-1]]),
        zone=zone,
        activity=activity,
        number=number,
        departure=schedule.departure[trip],
        arrival=schedule.departure[trip] + schedule.minutes[trip],
    )


def plan(
    trips: Demand,
    people: Population,
    inside: Any,
    walked: Any,
    anchors: Anchors,
    network: RoadNetwork,
    at_edge: Any,
    cache: Path,
    cost_policy: str,
    assumptions: Assumptions,
    seed: int,
) -> Plan:
    """`walked` are numbers of trips with a walk, `at_edge` the segments near the extract's edge."""
    count = int(trips.tour[-1]) + 1 if len(trips.tour) else 0
    first = np.searchsorted(trips.tour, np.arange(count + 1))
    owner = trips.person[first[:-1]]
    on_foot = np.isin(trips.trip, walked)
    walkers = np.unique(trips.person[on_foot])

    # Reasons of whole tours. The first one that applies stays.
    status = np.full(count, DRIVING)

    def refuse(tours: Any, reason: int) -> None:
        status[(status == DRIVING) & tours] = reason

    outside = np.bincount(trips.tour, ~inside[trips.zone], count) > 0
    refuse(np.isin(owner, walkers), WALKS_TODAY)
    refuse(outside, LEAVES_AREA)
    refuse(people.age[owner] < assumptions.youngest_age_band, NOT_ELIGIBLE)
    # The key of a person does not depend on what else is built, and the first trip numbers a tour.
    draw = uniform(seed, "roads/tour", people.key[owner], trips.number[first[:-1]])
    refuse(draw >= assumptions.tour_share, NOT_SELECTED)

    origin, target = _ends(trips, people, anchors, seed)
    wanted = status[trips.tour] == DRIVING
    placed = (origin.segment >= 0) & (target.segment >= 0)
    refuse(np.bincount(trips.tour, wanted & ~placed, count) > 0, NO_ANCHOR)

    asked = np.flatnonzero(status[trips.tour] == DRIVING)
    routes, cache_counts = search.cached(network, origin[asked], target[asked], cache, cost_policy)
    route = np.arange(len(asked))
    legs = np.repeat(route, np.diff(routes.first))
    drive = np.bincount(legs, search.driving_ms(network, routes) + routes.lost, len(asked))
    distance = np.bincount(legs, search.metres(network, routes), len(asked))
    planned = (trips.arrival - trips.departure)[asked] * MINUTE_MS
    cut = np.bincount(legs, at_edge[routes.edge >> 1], len(asked)) > 0
    tour = trips.tour[asked]
    for failed, reason in (
        (~routes.found, UNREACHABLE),
        (distance < assumptions.least_distance_m, TOO_NEAR),
        (cut, EDGE_OF_EXTRACT),
        (drive + assumptions.reserve_s * 1000 > planned, TOO_LATE),
    ):
        refuse(np.bincount(tour, failed, count) > 0, reason)

    # First come, first served within a household, in the order in which people leave.
    leaves, returns = trips.departure[first[:-1]], trips.arrival[first[1:] - 1]
    ready = np.flatnonzero(status == DRIVING)
    ready = ready[np.lexsort((ready, leaves[ready], people.household[owner[ready]]))]
    car_of = reserve(
        people.household[owner[ready]],
        leaves[ready],
        returns[ready],
        assumptions.cars_per_household,
    )
    status[ready[car_of < 0]] = CAR_IN_USE
    accepted = ready[car_of >= 0]
    cars, car = np.unique(
        np.column_stack([people.household[owner[accepted]], car_of[car_of >= 0]]),
        axis=0,
        return_inverse=True,
    )
    car_of_tour = np.full(count, -1)
    car_of_tour[accepted] = car.reshape(-1)

    driven = status[tour] == DRIVING
    row = asked[driven]
    outcome = status[trips.tour]
    outcome[on_foot] = ON_FOOT
    departure = trips.departure[row] * MINUTE_MS
    return Plan(
        demand=trips,
        status=outcome,
        row=row,
        car=car_of_tour[trips.tour[row]],
        routes=routes.take(np.flatnonzero(driven)),
        household=cars[:, 0],
        departure=departure,
        arrival=departure + drive[driven].astype(np.int64),
        planned_arrival=trips.arrival[row] * MINUTE_MS,
        counts={f"routes_{key}": value for key, value in cache_counts.items()},
    )


def reserve(household: Any, leaves: Any, returns: Any, cars: int) -> Any:
    """Number of the household's car per tour, or -1 if none is there.

    Tours come sorted by household and departure. A car that comes back in a minute can leave again
    in the same minute.
    """
    given = np.full(len(household), -1)
    free: list[int] = []
    for row in range(len(household)):
        if row == 0 or household[row] != household[row - 1]:
            free = [0] * cars
        for car, back in enumerate(free):
            if back <= leaves[row]:
                given[row] = car
                free[car] = int(returns[row])
                break
    return given


def _ends(trips: Demand, people: Population, anchors: Anchors, seed: int) -> tuple[Points, Points]:
    """Where every trip starts and ends. A trip starts where the one before ended.

    Homes belong to a household and workplaces to a person, for the whole day. Every other outing
    has a place of its own.
    """
    zones = len(anchors.first) - 1
    zone = np.minimum(trips.zone, zones - 1)
    known = trips.zone < zones
    key = people.key[trips.person]
    household = people.key[people.household_first[people.household[trips.person]]]
    home_zone = people.zone[trips.person]
    home = anchors.draw(seed, "roads/home", home_zone, household)
    work = anchors.draw(seed, "roads/work", zone, key, zone)
    other = anchors.draw(seed, "roads/other", zone, key, trips.number)
    is_home, is_work = trips.activity == HOME, trips.activity == WORK
    segment = np.select([is_home, is_work], [home.segment, work.segment], other.segment)
    share = np.select([is_home, is_work], [home.share, work.share], other.share)
    segment = np.where(known | is_home, segment, -1)
    at_home = trips.number == 0
    before = np.r_[0, np.arange(len(segment) - 1)] if len(segment) else np.empty(0, np.int64)
    return (
        Points(
            np.where(at_home, home.segment, segment[before]),
            np.where(at_home, home.share, share[before]),
        ),
        Points(segment, share),
    )
