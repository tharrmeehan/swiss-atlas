"""Compares the model with published figures and says which of them it was fitted to."""

from typing import Any, Literal

import numpy as np

from atlas_geo.adapters.statistics import AGE_BANDS, HOUSEHOLD_SIZES
from atlas_geo.contracts import PopulationMeasure, PopulationProfile
from atlas_geo.population import config
from atlas_geo.population.activities import DAY, Schedule
from atlas_geo.population.config import (
    COMMUTER,
    EDUCATION,
    ERRAND,
    HOME,
    LEISURE,
    OTHER_WORKER,
    PUPIL,
    STUDENT,
    WORK,
    WORKING_STUDENT,
    YOUNG_CHILD,
)
from atlas_geo.population.destinations import Places
from atlas_geo.population.households import WEIGHT_UNIT, Population
from atlas_geo.population.targets import Targets, WorkFlows
from atlas_geo.population.zones import CANTONS, Zones
from atlas_geo.report import Report

# Set before the first national run. A build that misses one of them is not published.
RESIDENTS_TOLERANCE = 0.001
AGE_TOLERANCE = 0.005
ROLE_TOLERANCE = 0.01
TRIPS_TOLERANCE = 0.05

Group = Literal["fitted", "derived", "compared"]
Unit = Literal["people", "households", "percent", "km", "trips"]


class Evaluation:
    def __init__(
        self,
        zones: Zones,
        targets: Targets,
        population: Population,
        role: Any,
        places: Places,
        schedule: Schedule,
        flows: WorkFlows,
        *,
        national: bool,
    ) -> None:
        self.zones, self.targets, self.population = zones, targets, population
        self.role, self.places, self.schedule = role, places, schedule
        # Country-wide survey figures say nothing about an extract of two cantons.
        self.national = national
        self.weight = population.weight / WEIGHT_UNIT
        self.flows = flows
        # The mobility survey covers ages 6+. No individual ages: apportion the weight of
        # each pupil by the canton share aged 6-14 among children aged 4-14.
        self.survey_weight = self.weight.copy()
        self.survey_weight[role == YOUNG_CHILD] = 0
        pupils = role == PUPIL
        home = population.zone[pupils]
        self.survey_weight[pupils] *= 1 - targets.kindergarten_age[home] / targets.school_age[home]
        self.measures: list[PopulationMeasure] = []

    def _add(
        self,
        key: str,
        group: Group,
        label: str,
        unit: Unit,
        model: float,
        reference: float | None,
        dataset: str,
        note: str | None = None,
    ) -> None:
        self.measures.append(
            PopulationMeasure(
                id=key,
                group=group,
                label=label,
                unit=unit,
                model=round(float(model), 2),
                reference=None if reference is None else round(float(reference), 2),
                dataset_id=dataset,
                note=note,
            )
        )

    def run(self, report: Report) -> tuple[list[PopulationMeasure], list[PopulationProfile]]:
        self._residents(report)
        self._joint()
        self._roles(report)
        self._trips(report)
        self._work()
        profiles = self._profiles() if self.national else []
        self._consistency(report)
        return self.measures, profiles

    # --- residents and households -----------------------------------------------------------------

    def _residents(self, report: Report) -> None:
        zones, targets, population = self.zones, self.targets, self.population
        model = np.bincount(population.zone, self.weight, zones.communes)
        self._add(
            "residents",
            "fitted",
            "Residents in private households",
            "people",
            model.sum(),
            targets.residents.sum(),
            config.PERSONS,
        )
        worst = np.abs(model - targets.residents)
        report.count(
            "population_fit",
            largest_commune_difference_people=round(float(worst.max()), 1),
            largest_commune_difference_share=round(float((worst / targets.residents).max()), 4),
        )
        report.check(
            "weighted residents match the published total",
            bool(abs(model.sum() / targets.residents.sum() - 1) < RESIDENTS_TOLERANCE),
            f"{model.sum():.0f} against {targets.residents.sum():.0f}, largest difference in one "
            f"commune {worst.max():.1f}",
        )
        households = population.household_weight / WEIGHT_UNIT
        self._add(
            "households",
            "fitted",
            "Private households",
            "households",
            households.sum(),
            targets.total_households.sum(),
            config.HOUSEHOLDS,
        )
        classes = np.minimum(population.household_size, len(HOUSEHOLD_SIZES)) - 1
        for index, size in enumerate(HOUSEHOLD_SIZES):
            self._add(
                f"households_{size}",
                "fitted",
                f"Households of {size}" if index else "People living alone",
                "households",
                households[classes == index].sum(),
                targets.national_households[index]
                if self.national
                else targets.households[:, index].sum(),
                config.HOUSEHOLDS,
            )
        # Ages are drawn from whole-number records, so they are only right on average.
        ages = np.bincount(population.age, self.weight, len(AGE_BANDS))
        reference = (
            targets.national_persons.sum(axis=1)
            if self.national
            else targets.persons_by_age.sum(axis=0)
        )
        for index, age in enumerate(AGE_BANDS):
            self._add(
                f"age_{age}",
                "fitted",
                f"Aged {age}",
                "people",
                ages[index],
                reference[index],
                config.PERSONS,
            )
        difference = np.abs(ages / ages.sum() - reference / reference.sum()).max()
        if self.national:
            report.check(
                "age classes match the published ones",
                bool(difference < AGE_TOLERANCE),
                f"largest difference {difference:.2%} of all residents",
            )

    def _joint(self) -> None:
        """Published for communes only with gaps, and not used by the model: a fair test."""
        targets, population = self.targets, self.population
        shape = (self.zones.communes, len(AGE_BANDS), len(HOUSEHOLD_SIZES))
        size = np.minimum(population.household_size, len(HOUSEHOLD_SIZES))[population.household] - 1
        index = np.ravel_multi_index((population.zone, population.age, size), shape)
        model = np.bincount(index, self.weight, np.prod(shape)).reshape(shape)
        known = ~np.isnan(targets.persons)
        for level, group in (("commune", None), ("canton", self.zones.canton)):
            if group is None:
                left, right = model[known], targets.persons[known]
            else:
                numbers = np.unique(group)
                left = np.array([(model * known)[group == n].sum(axis=0) for n in numbers])
                right = np.array([np.nansum(targets.persons[group == n], axis=0) for n in numbers])
            wrong = np.abs(left - right).sum() / 2 / right.sum()
            self._add(
                f"joint_{level}",
                "compared",
                f"Age and household size distribution gap by {level}",
                "percent",
                100 * wrong,
                None,
                config.PERSONS,
                "Half the sum of absolute differences divided by published residents "
                "in known cells",
            )

    # --- roles ------------------------------------------------------------------------------------

    def _roles(self, report: Report) -> None:
        inside = np.unique(self.zones.canton)
        survey = self.targets.commuters.loc[inside]
        adult = self.population.age > 0
        by_canton = np.bincount(
            self.zones.canton[self.population.zone[adult]], self.weight[adult], CANTONS + 1
        )
        scale = by_canton[inside] / survey["persons_15_plus"]
        working = np.isin(self.role, (COMMUTER, WORKING_STUDENT))
        studying = np.isin(self.role, (STUDENT, WORKING_STUDENT))
        for key, label, members, column in (
            ("commuters", "Commuters to work", working, "work_commuters"),
            (
                "students",
                "Commuters to education, from the age of 15",
                studying,
                "education_commuters",
            ),
            (
                "other_workers",
                "Working at home or without a fixed place",
                self.role == OTHER_WORKER,
                "employed_not_commuting",
            ),
        ):
            model, reference = self.weight[members].sum(), (survey[column] * scale).sum()
            self._add(key, "fitted", label, "people", model, reference, config.COMMUTERS)
            if key != "other_workers" and self.national:
                report.check(
                    f"{key} match the survey",
                    bool(abs(model / reference - 1) < ROLE_TOLERANCE),
                    f"{model:.0f} against {reference:.0f}",
                )

    # --- trips ------------------------------------------------------------------------------------

    def _trip_km(self) -> Any:
        schedule, home = self.schedule, self.population.zone[self.schedule.person]
        starts = np.zeros(len(home), dtype=np.bool_)
        starts[schedule.first[:-1][np.diff(schedule.first) > 0]] = True
        origin = np.where(starts, home, schedule.origin)
        far = np.where(schedule.zone != home, schedule.zone, origin)
        return self.places.distance[home, far]

    def _trips(self, report: Report) -> None:
        schedule = self.schedule
        weight = self.survey_weight[schedule.person]
        residents = self.survey_weight.sum()
        self._add(
            "mobile",
            "compared",
            "Residents who leave home on a weekday",
            "percent",
            100 * self.survey_weight[np.diff(schedule.first) > 0].sum() / residents,
            100 * self.targets.mobile["monday_to_friday"] if self.national else None,
            config.MOBILE,
        )
        km = self._trip_km()
        table = self.targets.weekday_trips
        groups = {
            "work": (WORK, "Trips for work"),
            "education": (EDUCATION, "Trips for education"),
            "errand": (ERRAND, "Trips for errands"),
            "leisure": (LEISURE, "Trips for leisure"),
        }
        for key, (purpose, label) in groups.items():
            members = schedule.purpose == purpose
            model = weight[members].sum() / residents
            reference = float(table.loc[key, "trips_per_person"])
            fitted = key != "education"
            self._add(
                f"trips_{key}",
                "fitted" if fitted else "compared",
                f"{label} per person and weekday",
                "trips",
                model,
                reference if self.national else None,
                config.WEEKDAY_TRIPS,
                None
                if fitted
                else "The survey average includes school holidays, the modelled day does not",
            )
            if fitted and self.national:
                report.check(
                    f"trips for {key} match the survey",
                    bool(abs(model / reference - 1) < TRIPS_TOLERANCE),
                    f"{model:.3f} against {reference:.3f} per person",
                )
            length = float(table.loc[key, "km_per_person"] / table.loc[key, "trips_per_person"])
            self._add(
                f"km_{key}",
                "fitted" if key != "education" else "compared",
                f"{label}: average distance",
                "km",
                np.average(km[members], weights=weight[members]),
                length if self.national else None,
                config.WEEKDAY_TRIPS,
                "Survey distance used to estimate travel time, not to choose workplaces"
                if key == "work"
                else None,
            )

    def _work(self) -> None:
        """Ways to work of all commuters, whether or not they go on this day."""
        members = np.isin(self.role, (COMMUTER, WORKING_STUDENT))
        home, work = self.population.zone[members], self.places.work[members]
        weight = self.weight[members]
        km = self.places.distance[home, work]
        inside = np.unique(self.zones.canton)
        named = work < self.zones.communes
        # Compare like for like: rescale each source row to the commuters living in that zone.
        flows = self.flows
        supply = np.bincount(flows.home, flows.employees, self.zones.communes)
        demand = np.bincount(home, weight, self.zones.communes)
        expected = flows.employees * demand[flows.home] / supply[flows.home]
        self._add(
            "work_local",
            "fitted",
            "Commuters working in their home commune",
            "percent",
            100 * weight[home == work].sum() / weight.sum(),
            100 * expected[flows.home == flows.work].sum() / weight.sum(),
            config.MATRIX,
            "Matrix shares scaled to the modelled commuters of each commune",
        )
        stride = self.zones.outside + 1
        indices = np.searchsorted(flows.home * stride + flows.work, home * stride + work)
        actual = np.bincount(indices, weight, len(expected))
        self._add(
            "work_gap",
            "derived",
            "Work destination distribution gap",
            "percent",
            50 * np.abs(expected - actual).sum() / weight.sum(),
            None,
            config.MATRIX,
            "Half the absolute differences across pairs, relative to all commuters. "
            "Small flows often have no record.",
        )
        self._add(
            "work_named",
            "derived",
            "Commuters whose commune of work is named",
            "percent",
            100 * weight[named].sum() / weight.sum(),
            None,
            config.MATRIX,
        )
        survey = self.targets.commuters.loc[inside]
        canton = np.where(
            named,
            self.zones.canton[np.minimum(work, self.zones.communes - 1)],
            np.where(work < self.zones.outside, work - self.zones.communes + 1, 0),
        )
        same = canton == self.zones.canton[home]
        self._add(
            "work_same_canton",
            "compared",
            "Commuters who work in their own canton",
            "percent",
            100 * weight[same].sum() / weight[canton != 0].sum(),
            100 * survey["work_within_canton"].sum() / survey["work_known_route"].sum(),
            config.COMMUTERS,
        )
        studying = np.isin(self.role, (STUDENT, WORKING_STUDENT))
        school, own = self.places.education[studying], self.population.zone[studying]
        same = self.zones.canton[school] == self.zones.canton[own]
        self._add(
            "education_same_canton",
            "compared",
            "People in education from the age of 15 who stay in their own canton",
            "percent",
            100 * np.average(same, weights=self.weight[studying]),
            (100 * survey["education_within_canton"].sum() / survey["education_known_route"].sum())
            if self.national
            else None,
            config.COMMUTERS,
        )
        if not self.national:
            return
        reference = self.targets.commute_length.set_index(["measure", "class"])["value"]
        self._add(
            "commute_km",
            "compared",
            "Average way to work",
            "km",
            np.average(km, weights=weight),
            reference["distance", "mean"],
            config.COMMUTE_LENGTH,
        )
        edges = {"0-1": (0, 1), "1-5": (1, 5), "5-10": (5, 10), "10-50": (10, 50), "50+": (50, 1e9)}
        for name, (low, high) in edges.items():
            here = (km > low) & (km <= high)
            self._add(
                f"commute_km_{name}",
                "compared",
                f"Ways to work of {name.replace('-', ' to ').replace('+', ' or more')} km",
                "percent",
                100 * weight[here].sum() / weight.sum(),
                reference["distance", name],
                config.COMMUTE_LENGTH,
            )
        jobs = self.targets.all_jobs / self.targets.all_jobs.sum()
        workers = np.bincount(work[named], weight[named], self.zones.communes)
        self._add(
            "jobs",
            "compared",
            "Distribution gap between named workplaces and jobs",
            "percent",
            100 * np.abs(workers / workers.sum() - jobs).sum() / 2,
            None,
            config.JOBS,
            "Jobs also count cross-border commuters and second jobs, so the two cannot agree fully",
        )

    # --- times ------------------------------------------------------------------------------------

    def _profiles(self) -> list[PopulationProfile]:
        targets = self.targets
        result = [
            PopulationProfile(
                id="weekday",
                group="compared",
                label="On the move, any purpose",
                dataset_id=config.WEEKDAY_HOURS,
                reference=targets.weekday_hours["monday_to_friday"].round(2).tolist(),
                model=self._on_the_move(None),
            )
        ]
        for key, purpose, label, columns in (
            ("work", WORK, "On the move for work", ["work"]),
            ("education", EDUCATION, "On the move for education", ["education"]),
            ("errand", ERRAND, "On the move for errands", ["errand", "other"]),
            ("leisure", LEISURE, "On the move for leisure", ["leisure"]),
        ):
            result.append(
                PopulationProfile(
                    id=key,
                    group="fitted",
                    label=label,
                    dataset_id=config.HOURLY,
                    reference=targets.hourly[columns].sum(axis=1).round(2).tolist(),
                    model=self._on_the_move(purpose),
                )
            )
        return result

    def _on_the_move(self, purpose: int | None) -> list[float]:
        """Percent of residents who are on the way at least briefly in each hour."""
        schedule = self.schedule
        members = (
            np.ones(len(schedule.departure), dtype=np.bool_)
            if purpose is None
            else schedule.purpose == purpose
        )
        person = schedule.person[members]
        start = schedule.departure[members] // 60
        end = (schedule.departure[members] + schedule.minutes[members] - 1) // 60
        residents = self.survey_weight.sum()
        shares = []
        for hour in range(24):
            there = np.unique(person[(start <= hour) & (hour <= end)])
            shares.append(round(100 * float(self.survey_weight[there].sum() / residents), 2))
        return shares

    # --- consistency ------------------------------------------------------------------------------

    def _consistency(self, report: Report) -> None:
        schedule, population = self.schedule, self.population
        arrival = schedule.departure + schedule.minutes
        person = schedule.person
        following = person[1:] == person[:-1]
        report.check(
            "days are in order, without overlaps",
            bool((schedule.departure[1:] >= arrival[:-1])[following].all())
            and bool((schedule.minutes > 0).all())
            and bool((schedule.departure >= 0).all())
            and bool((arrival < DAY).all()),
            f"{len(arrival)} trips",
        )
        moving = np.diff(schedule.first) > 0
        last = schedule.first[1:][moving] - 1
        report.check(
            "everybody ends the day at home",
            bool((schedule.activity[last] == HOME).all())
            and bool((schedule.zone[last] == population.zone[moving]).all()),
            f"{int(moving.sum())} people with trips",
        )
        report.check(
            "being at home means being in the home commune",
            bool((schedule.zone == population.zone[person])[schedule.activity == HOME].all()),
            "",
        )
        report.check(
            "pupils are children, workers are not",
            bool((population.age[self.role == PUPIL] == 0).all())
            and bool((population.age[np.isin(self.role, (COMMUTER, OTHER_WORKER))] > 0).all()),
            "",
        )
        grown = np.maximum.reduceat(population.age, population.household_first[:-1])
        report.check(
            "no household consists of children only", bool((grown > 0).all()), f"{len(grown)}"
        )
