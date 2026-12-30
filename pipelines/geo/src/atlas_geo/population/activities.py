"""One weekday for every resident, as a list of trips.

Everybody starts at home at midnight and is back before the next one. A trip leads to a place and to
what is done there; the person stays until the next trip. Times are whole minutes of local time.
"""

import math
import os
from collections.abc import Sequence
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass, replace
from multiprocessing import get_context
from statistics import NormalDist
from typing import Any, NamedTuple

import numpy as np

from atlas_geo.population.config import (
    COMMUTER,
    EDUCATION,
    ERRAND,
    HOME,
    LEISURE,
    PUPIL,
    STUDENT,
    WORK,
    WORKING_STUDENT,
    YOUNG_CHILD,
    Assumptions,
)
from atlas_geo.population.destinations import Places
from atlas_geo.population.draws import uniform
from atlas_geo.population.households import WEIGHT_UNIT, Population
from atlas_geo.population.targets import Targets
from atlas_geo.population.zones import Zones
from atlas_geo.report import Report

DAY = 24 * 60
# The last trip ends before this minute, so that nobody is on the way at midnight.
_LAST_ARRIVAL = DAY - 5
_FIRST_OUTING = 7 * 60
_REST_AT_HOME = 15
_SHORTEST_STAY = 10
_MOST_OUTINGS = 3
_NORMAL = NormalDist()
# Independent draws per person, by name.
_DRAWS = (
    "attends", "duty", "kind", "out", "back", "pace", "stop", "stop_stay", "midday", "noon",
    "evening", "evening_kind", "evening_time", "evening_stay", "evening_place",
    "leaves_home", "outings_1", "outings_2",
    "kind_1", "time_1", "stay_1", "place_1",
    "kind_2", "time_2", "stay_2", "place_2",
    "kind_3", "time_3", "stay_3", "place_3",
)  # fmt: skip


class Trip(NamedTuple):
    departure: int
    minutes: int
    zone: int
    activity: int
    # What the way counts as. A way home has the purpose of the outing it ends, as in the survey.
    purpose: int

    @property
    def arrival(self) -> int:
        return self.departure + self.minutes


@dataclass(frozen=True)
class Schedule:
    """Trips of all people, in order. `first` has one entry more than there are people."""

    first: Any
    departure: Any
    minutes: Any
    zone: Any
    activity: Any
    purpose: Any

    @property
    def person(self) -> Any:
        return np.repeat(np.arange(len(self.first) - 1), np.diff(self.first))

    @property
    def origin(self) -> Any:
        """Zone a trip starts in: where the trip before ended. The first one starts at home."""
        return np.r_[-1, self.zone[:-1]]


def snapshot(schedule: Schedule, minute: int) -> tuple[Any, Any]:
    """Trip each person made last, or -1, and whether it is still under way at a minute.

    The browser answers the same question with a running balance of events. This direct version is
    the reference it is checked against.
    """
    started = schedule.departure <= minute
    latest = np.full(len(schedule.first) - 1, -1)
    rows = np.flatnonzero(started)
    latest[schedule.person[rows]] = rows
    moving = np.zeros(len(latest), dtype=np.bool_)
    out = latest >= 0
    arrival = schedule.departure + schedule.minutes
    moving[out] = minute < arrival[latest[out]]
    return latest, moving


class Clockwork:
    """Turns a share of people on the move per hour into times of day."""

    def __init__(self, share_by_hour: Sequence[float]) -> None:
        self.line = np.r_[0.0, np.cumsum(np.asarray(share_by_hour, dtype=float))]
        self.hours = np.arange(25) * 60.0

    def time(self, draw: float, start: float, end: float) -> float:
        low, high = np.interp((start, end), self.hours, self.line)
        return float(np.interp(low + draw * (high - low), self.line, self.hours))


@dataclass(frozen=True)
class Rhythm:
    """Shares solved from the number of trips in the survey, and the times of each purpose."""

    work_attendance: float
    evening_leisure: float
    outings_twice: float
    outing_leisure: float
    fixed_minutes: dict[int, float]
    school_minutes: tuple[float, float, float]  # pupils, 16 to 20, older
    clocks: dict[int, Clockwork]


def travel_minutes(fixed: float, km: float, pace: float, assumptions: Assumptions) -> int:
    """Estimated duration. `pace` between 0 and 1 varies it by a fifth around the average."""
    return max(1, round((fixed + assumptions.minutes_per_km * km) * (0.8 + 0.4 * pace)))


def tune(
    zones: Zones,
    targets: Targets,
    population: Population,
    role: Any,
    places: Places,
    assumptions: Assumptions,
    report: Report,
) -> Rhythm:
    """Solve the shares that the survey decides. Everything it does not decide is an assumption."""
    trips = targets.weekday_trips
    weight = population.weight / WEIGHT_UNIT
    # The survey starts at the age of 6.
    children = population.age == 0
    residents = (
        weight.sum()
        - (
            weight[children]
            * (
                1
                - targets.school_age[population.zone[children]]
                + targets.kindergarten_age[population.zone[children]]
            )
        ).sum()
    )
    wanted = {name: float(trips.loc[name, "trips_per_person"]) * residents for name in trips.index}
    per_trip = {
        name: float(trips.loc[name, "minutes_per_person"] / trips.loc[name, "trips_per_person"])
        - assumptions.minutes_per_km
        * float(trips.loc[name, "km_per_person"] / trips.loc[name, "trips_per_person"])
        for name in trips.index
    }
    schooling = targets.education_trips
    school = [
        float(schooling.loc[age, "minutes_per_trip"])
        - assumptions.minutes_per_km * float(schooling.loc[age, "km_per_trip"])
        for age in ("16-20", "21+")
    ]
    # Pupils: the average of both age groups, weighted by their years.
    young = schooling.loc[["6-12", "13-15"]]
    years = np.array([7, 3])
    pupil = float(
        (
            (young["minutes_per_trip"] - assumptions.minutes_per_km * young["km_per_trip"]) * years
        ).sum()
        / years.sum()
    )

    a = assumptions
    commuters = np.isin(role, (COMMUTER, WORKING_STUDENT))
    at_work = np.where(role == WORKING_STUDENT, 1 - a.school_day_of_working_students, 1.0)
    way = places.distance[population.zone, np.maximum(places.work, 0)]
    near = per_trip["work"] + a.minutes_per_km * way <= a.lunch_travel_limit
    regular = 1 - a.late_shift - a.half_day
    lunch = regular * a.lunch_at_home * near
    ways = (weight * at_work * (2 + 2 * lunch))[commuters].sum()
    attendance = wanted["work"] / ways
    report.check(
        "commuters can make the work trips of the survey", attendance <= 1, f"{attendance:.1%} go"
    )
    working = (weight * at_work)[commuters].sum() * min(attendance, 1)

    pupils = weight[role == PUPIL].sum() * a.pupil_attendance
    students = weight[role == STUDENT].sum() + (
        weight[role == WORKING_STUDENT].sum() * a.school_day_of_working_students
    )
    away = working + pupils + students * a.student_attendance
    at_home = weight[role != YOUNG_CHILD].sum() - away
    errands = wanted["errand"]
    stops = working * regular * a.errand_on_the_way_home
    evenings = away * a.evening_out
    outings = (errands - stops + wanted["leisure"]) / 2 - evenings
    leaving = (weight * _leaves_home(targets, population, role, a))[role != YOUNG_CHILD].sum()
    leaving *= at_home / weight[role != YOUNG_CHILD].sum()
    twice = (outings / leaving - 1) / (_MOST_OUTINGS - 1)
    leisure = (wanted["leisure"] / 2 - evenings * a.evening_leisure) / outings
    report.check(
        "outings can make the other trips of the survey",
        0 <= twice <= 1 and 0 <= leisure <= 1,
        f"{twice:.2f} for a further outing, {leisure:.2f} leisure",
    )
    report.count(
        "population_rhythm",
        residents_aged_6_and_over=round(residents),
        commuters_at_work=round(attendance, 4),
        chance_of_further_outing=round(twice, 4),
        leisure_share_of_outings=round(leisure, 4),
    )
    hourly = targets.hourly
    other = hourly["errand"] + hourly["other"]
    return Rhythm(
        work_attendance=min(attendance, 1),
        evening_leisure=a.evening_leisure,
        outings_twice=float(np.clip(twice, 0, 1)),
        outing_leisure=float(np.clip(leisure, 0, 1)),
        fixed_minutes={
            WORK: per_trip["work"],
            ERRAND: per_trip["errand"],
            LEISURE: per_trip["leisure"],
        },
        school_minutes=(pupil, school[0], school[1]),
        clocks={
            WORK: Clockwork(hourly["work"]),
            EDUCATION: Clockwork(hourly["education"]),
            ERRAND: Clockwork(other),
            LEISURE: Clockwork(hourly["leisure"]),
        },
    )


def _leaves_home(targets: Targets, population: Population, role: Any, a: Assumptions) -> Any:
    """Chance to leave home on a day without work or school, by age class."""
    mobile = targets.mobile
    old = {
        6: (mobile["65-69"] + mobile["70-74"]) / 2,
        7: (mobile["75-79"] + mobile["80+"]) / 2,
        8: mobile["80+"],
    }
    chance = np.full(9, a.out_of_home_under_65)
    for age, share in old.items():
        chance[age] = share
    return np.where(role == YOUNG_CHILD, 0.0, chance[population.age])


def plan(
    targets: Targets,
    population: Population,
    role: Any,
    places: Places,
    rhythm: Rhythm,
    assumptions: Assumptions,
    seed: int,
    report: Report,
) -> Schedule:
    """Every person is planned alone, so the work is split without any effect on the result."""
    leaves = _leaves_home(targets, population, role, assumptions)
    table = (population.key, population.zone, population.age, role, places.work, places.education)
    parts = [
        tuple(column[low : low + _PART] for column in (*table, leaves))
        for low in range(0, len(population.key), _PART)
    ]
    shared = (replace(places, work=None, education=None), rhythm, assumptions, seed)
    if len(parts) > 1:
        # `spawn` starts clean processes. Copies of this one would inherit locks of its threads.
        with ProcessPoolExecutor(
            os.cpu_count(), get_context("spawn"), initializer=_share, initargs=shared
        ) as pool:
            done = list(pool.map(_plan_part, parts))
    else:
        _share(*shared)
        done = [_plan_part(part) for part in parts]
    counts = np.concatenate([part[0] for part in done])
    trips = np.concatenate([part[1] for part in done])
    dropped = sum(part[2] for part in done)
    report.count("population_trips", trips=len(trips), outings_without_room=dropped)
    return Schedule(np.r_[0, np.cumsum(counts)], *trips.T)


_PART = 100_000
_shared: tuple[Places, Rhythm, Assumptions, int]


def _share(places: Places, rhythm: Rhythm, assumptions: Assumptions, seed: int) -> None:
    global _shared
    _shared = (places, rhythm, assumptions, seed)


def _plan_part(part: tuple[Any, ...]) -> tuple[Any, Any, int]:
    """Number of trips per person, the trips, and how many outings found no room."""
    places, rhythm, assumptions, seed = _shared
    key, *columns = part
    draws = {name: uniform(seed, f"day/{name}", key).tolist() for name in _DRAWS}
    counts: list[int] = []
    trips: list[Trip] = []
    dropped = 0
    rows = zip(*(column.tolist() for column in columns), strict=True)
    for person, (home, age, own_role, work, education, leaves) in enumerate(rows):
        planner = _Planner(
            home=home,
            draw={name: values[person] for name, values in draws.items()},
            places=places,
            rhythm=rhythm,
            assumptions=assumptions,
        )
        planner.duty(own_role, age, work, education)
        if own_role != YOUNG_CHILD:
            planner.free_time(leaves)
        trips.extend(planner.trips)
        dropped += planner.dropped
        counts.append(len(planner.trips))
    # Half the usual width. For the whole country that saves a gigabyte.
    table = np.array(trips, dtype=np.int32).reshape(-1, len(Trip._fields))
    return np.array(counts, dtype=np.int64), table, dropped


class _Planner:
    """The day of one person."""

    def __init__(
        self,
        home: int,
        draw: dict[str, float],
        places: Places,
        rhythm: Rhythm,
        assumptions: Assumptions,
    ) -> None:
        self.home = home
        self.draw = draw
        self.places = places
        self.rhythm = rhythm
        self.assumptions = assumptions
        self.trips: list[Trip] = []
        self.dropped = 0

    # --- ways -------------------------------------------------------------------------------------

    def _way(self, zone: int, fixed: float) -> int:
        km = float(self.places.distance[self.home, zone])
        return travel_minutes(fixed, km, self.draw["pace"], self.assumptions)

    def _place(self, purpose: int, draw: float) -> int:
        shares = self.places.errand if purpose == ERRAND else self.places.leisure
        line = shares[self.home]
        return min(int(np.searchsorted(line, draw, side="right")), len(line) - 1)

    def _go(self, start: float, way: int, zone: int, purpose: int) -> Trip:
        trip = Trip(round(start), way, zone, purpose, purpose)
        self.trips.append(trip)
        return trip

    def _return(self, start: float, way: int, purpose: int) -> Trip:
        trip = Trip(round(start), way, self.home, HOME, purpose)
        self.trips.append(trip)
        return trip

    # --- work and school --------------------------------------------------------------------------

    def duty(self, role: int, age: int, work: int, education: int) -> None:
        a, draw = self.assumptions, self.draw
        if role == WORKING_STUDENT:
            school = draw["duty"] < a.school_day_of_working_students
            role = STUDENT if school else COMMUTER
        if role == COMMUTER and draw["attends"] < self.rhythm.work_attendance:
            self._work(work)
        elif role == PUPIL and draw["attends"] < a.pupil_attendance:
            self._school(education)
        elif role == STUDENT and draw["attends"] < a.student_attendance:
            self._study(education, self.rhythm.school_minutes[1 if age == 1 else 2])

    def _work(self, zone: int) -> None:
        a, draw, clock = self.assumptions, self.draw, self.rhythm.clocks[WORK]
        way = self._way(zone, self.rhythm.fixed_minutes[WORK])
        half = way / 2
        shift = 120 if a.late_shift <= draw["kind"] < a.late_shift + a.half_day else 240
        latest = _LAST_ARRIVAL - 2 * way - shift
        if latest < 5:
            raise ValueError("work round trip and shift cannot fit in a weekday")
        if draw["kind"] < a.late_shift:
            out = self._go(min(clock.time(draw["out"], 660, 840) - half, latest), way, zone, WORK)
            back = max(clock.time(draw["back"], 1200, 1380) - half, out.arrival + shift)
            self._return(min(back, _LAST_ARRIVAL - way), way, WORK)
            return
        start = min(max(clock.time(draw["out"], 240, 600) - half, 5), latest)
        out = self._go(start, way, zone, WORK)
        if draw["kind"] < a.late_shift + a.half_day:
            back = max(clock.time(draw["back"], 660, 840) - half, out.arrival + 120)
            self._return(min(back, _LAST_ARRIVAL - way), way, WORK)
            return
        back = max(
            clock.time(self._linked("out", "back"), 900, 1230) - half,
            out.arrival + 240,
        )
        if (
            way <= a.lunch_travel_limit
            and draw["midday"] < a.lunch_at_home
            and out.arrival <= 630
            and back >= 870
        ):
            noon = self._return(690 + 45 * draw["noon"], way, WORK)
            self._go(noon.arrival + 50, way, zone, WORK)
            back = max(back, self.trips[-1].arrival + 60)
        if draw["stop"] < a.errand_on_the_way_home and back + way < 1200:
            self._stop_on_the_way(back, way)
        else:
            self._return(min(back, _LAST_ARRIVAL - way), way, WORK)

    def _stop_on_the_way(self, start: float, way: int) -> None:
        """An errand in the home commune before the last bit of the way home."""
        # The commute ends in the home commune. Only the last local leg is an errand return.
        self.trips.append(Trip(round(start), way, self.home, ERRAND, WORK))
        short = self._way(self.home, self.rhythm.fixed_minutes[ERRAND])
        stay = self._stay(self.assumptions.errand_minutes / 2, self.draw["stop_stay"])
        self._return(self.trips[-1].arrival + stay, short, ERRAND)

    def _linked(self, one: str, other: str) -> float:
        """A draw that tends to be low when the first one is low."""
        share = self.assumptions.day_length_correlation
        first, second = (
            _NORMAL.inv_cdf(min(max(self.draw[name], 1e-6), 1 - 1e-6)) for name in (one, other)
        )
        return _NORMAL.cdf(share * first + math.sqrt(1 - share**2) * second)

    def _school(self, zone: int) -> None:
        a, draw, clock = self.assumptions, self.draw, self.rhythm.clocks[EDUCATION]
        way = self._way(zone, self.rhythm.school_minutes[0])
        self._go(clock.time(draw["out"], 430, 510) - way / 2, way, zone, EDUCATION)
        noon = 690 + 30 * draw["noon"]
        if draw["kind"] < a.pupil_half_day:
            self._return(noon, way, EDUCATION)
            return
        if draw["kind"] < a.pupil_half_day + a.pupil_lunch_at_home:
            lunch = self._return(noon, way, EDUCATION)
            self._go(max(805 - way, lunch.arrival + 20), way, zone, EDUCATION)
        back = max(clock.time(draw["back"], 900, 1020), self.trips[-1].arrival + 60)
        self._return(back, way, EDUCATION)

    def _study(self, zone: int, fixed: float) -> None:
        a, draw, clock = self.assumptions, self.draw, self.rhythm.clocks[EDUCATION]
        way = self._way(zone, fixed)
        latest = _LAST_ARRIVAL - 2 * way - 120
        if latest < 5:
            raise ValueError("study round trip and class cannot fit in a weekday")
        start = min(max(clock.time(draw["out"], 390, 570) - way / 2, 5), latest)
        out = self._go(start, way, zone, EDUCATION)
        window = (720, 840) if draw["kind"] < a.student_half_day else (900, 1140)
        back = max(clock.time(draw["back"], *window) - way / 2, out.arrival + 120)
        self._return(min(back, _LAST_ARRIVAL - way), way, EDUCATION)

    # --- free time --------------------------------------------------------------------------------

    def _stay(self, average: float, draw: float) -> float:
        """Many short stays and few long ones, around a given average."""
        least = average / 3
        return min(least - (average - least) * math.log(1 - draw), 4 * average)

    def free_time(self, leaves_home: float) -> None:
        a, draw = self.assumptions, self.draw
        if self.trips:
            if draw["evening"] < a.evening_out:
                purpose = LEISURE if draw["evening_kind"] < a.evening_leisure else ERRAND
                start = self.trips[-1].arrival + _REST_AT_HOME
                self._outing(
                    purpose, "evening_time", "evening_stay", "evening_place", start, from_now=True
                )
            return
        if draw["leaves_home"] >= leaves_home:
            return
        count = 1 + sum(
            draw[f"outings_{index}"] < self.rhythm.outings_twice
            for index in range(1, _MOST_OUTINGS)
        )
        wanted = []
        for index in range(1, count + 1):
            leisure = draw[f"kind_{index}"] < self.rhythm.outing_leisure
            purpose = LEISURE if leisure else ERRAND
            middle = self.rhythm.clocks[purpose].time(draw[f"time_{index}"], _FIRST_OUTING, 1350)
            wanted.append((middle, index, purpose))
        for _, index, purpose in sorted(wanted):
            earliest = self.trips[-1].arrival + _REST_AT_HOME if self.trips else _FIRST_OUTING
            self._outing(purpose, f"time_{index}", f"stay_{index}", f"place_{index}", earliest)

    def _outing(
        self,
        purpose: int,
        time: str,
        stay: str,
        place: str,
        earliest: float,
        *,
        from_now: bool = False,
    ) -> None:
        """Out and back. The survey's times apply to the middle of the outing."""
        a, clock = self.assumptions, self.rhythm.clocks[purpose]
        zone = self._place(purpose, self.draw[place])
        way = self._way(zone, self.rhythm.fixed_minutes[purpose])
        average = a.errand_minutes if purpose == ERRAND else a.leisure_minutes
        length = self._stay(average, self.draw[stay])
        latest = _LAST_ARRIVAL - 2 * way - _SHORTEST_STAY
        if earliest > latest:
            self.dropped += 1
            return
        window = (min(earliest, 1320), 1350) if from_now else (_FIRST_OUTING, 1350)
        middle = clock.time(self.draw[time], *window)
        start = min(max(middle - length / 2 - way, earliest), latest)
        length = min(length, _LAST_ARRIVAL - start - 2 * way)
        out = self._go(start, way, zone, purpose)
        self._return(out.arrival + max(length, _SHORTEST_STAY), way, purpose)
