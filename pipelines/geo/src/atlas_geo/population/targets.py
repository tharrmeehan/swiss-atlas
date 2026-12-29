"""Moves every table to the communes of the atlas and keeps what is unknown visible."""

from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from atlas_geo.adapters import statistics
from atlas_geo.population import config
from atlas_geo.population.config import Assumptions
from atlas_geo.population.zones import CANTONS, Zones
from atlas_geo.report import Report

# Average size of a household with six or more people where the publisher hides it.
LARGE_HOUSEHOLD = 6.5


@dataclass(frozen=True)
class Targets:
    """Published figures on the zones of the model."""

    residents: Any  # [commune], in private households
    total_households: Any  # [commune], without imputation
    # Suppressed parts hold the stand-in of `Assumptions.suppressed_cell`.
    households: Any  # [commune, size]
    persons_by_age: Any  # [commune, age]
    persons_in_large_households: Any  # [commune]
    # NaN where any part is suppressed. Only for the comparison.
    persons: Any  # [commune, age, size]
    national_persons: Any  # [age, size]
    national_households: Any  # [size]
    service_jobs: Any  # [commune]
    all_jobs: Any  # [commune]
    school_age: Any  # [commune], share of 4 to 14 among children under 15
    kindergarten_age: Any  # [commune], share of 4 and 5 among children under 15
    commuters: pd.DataFrame
    employment: pd.DataFrame
    hourly: pd.DataFrame
    weekday_hours: pd.DataFrame
    weekday_trips: pd.DataFrame
    mobile: dict[str, float]
    education_trips: pd.DataFrame
    commute_length: pd.DataFrame


@dataclass(frozen=True)
class WorkFlows:
    """Where the employees of a commune work. Rows are sorted by home, then work zone."""

    home: Any
    work: Any
    employees: Any


def load(
    inputs: Mapping[str, Path], zones: Zones, assumptions: Assumptions, report: Report
) -> Targets:
    changes = statistics.commune_changes(inputs[config.CHANGES])
    source = statistics.households(inputs[config.HOUSEHOLDS], inputs[config.PERSONS])
    numeric = np.array([unit.isdigit() and unit != "8100" for unit in source.units])
    numbers = np.array([int(u) if u.isdigit() else 0 for u in source.units])[numeric]
    row = _rows(numbers, changes, zones)
    _check_cover(row, zones, "household tables", report)

    here = row >= 0

    def total(values: Any) -> Any:
        return _sum(values[numeric], row, zones.communes)

    def suppressed(values: Any) -> int:
        return int(np.isnan(values[numeric][here]).sum())

    stand_in = assumptions.suppressed_cell
    households = np.where(np.isnan(source.households), stand_in, source.households)
    large = source.persons_by_size[:, -1]
    large = np.where(np.isnan(large), households[:, -1] * LARGE_HOUSEHOLD, large)
    ages = np.where(np.isnan(source.persons_by_age), stand_in, source.persons_by_age)

    jobs = statistics.tertiary_jobs(inputs[config.JOBS])
    job_row = _rows(jobs["unit"].to_numpy(), changes, zones)
    _check_cover(job_row, zones, "job totals", report)
    school = statistics.school_age_share(inputs[config.CHILDREN])
    shares = np.array([school[code] for code in zones.canton_code])
    mobile = statistics.classes(inputs[config.MOBILE])
    country = source.units.index("8100")
    # Combine the same survey rows for trip counts, lengths and duration intercepts.
    trips = statistics.classes(inputs[config.WEEKDAY_TRIPS]).set_index("purpose")
    related = ["business", "escort", "other"]
    trips.loc["errand"] = trips.loc[["errand", *related]].sum()
    service = np.where(np.isnan(jobs["tertiary"]), stand_in, jobs["tertiary"])
    all_jobs = np.where(np.isnan(jobs["total"]), stand_in, jobs["total"])
    result = Targets(
        residents=total(source.residents),
        total_households=total(source.total_households),
        households=total(households),
        persons_by_age=total(ages),
        persons_in_large_households=total(large),
        persons=total(source.persons),
        national_persons=source.persons[country],
        national_households=source.households[country],
        service_jobs=_sum(service, job_row, zones.communes),
        all_jobs=_sum(all_jobs, job_row, zones.communes),
        school_age=shares[:, 0],
        kindergarten_age=shares[:, 1],
        commuters=statistics.commuters(inputs[config.COMMUTERS]),
        employment=statistics.employment(inputs[config.EMPLOYMENT]),
        hourly=statistics.classes(inputs[config.HOURLY]),
        weekday_hours=statistics.classes(inputs[config.WEEKDAY_HOURS]),
        weekday_trips=trips.drop(related),
        mobile=dict(zip(mobile["group"], mobile["share"] / 100, strict=True)),
        education_trips=statistics.classes(inputs[config.EDUCATION_TRIPS]).set_index("age"),
        commute_length=statistics.classes(inputs[config.COMMUTE_LENGTH]),
    )
    check_support(result)
    report.check(
        "household residents do not exceed the resident population",
        bool((result.residents <= zones.residents).all()),
        f"{int(result.residents.sum())} in private households of {int(zones.residents.sum())}",
    )
    report.count(
        "population_targets",
        suppressed_household_cells=suppressed(source.households),
        suppressed_age_cells=suppressed(source.persons_by_age),
        suppressed_joint_cells=suppressed(source.persons),
        residents=int(zones.residents.sum()),
        residents_in_private_households=int(result.residents.sum()),
        residents_not_modelled=int(zones.residents.sum() - result.residents.sum()),
        communes_renumbered=len(changes),
    )
    return result


def check_support(targets: Targets) -> None:
    """Without these margins no sample or destination distribution can be defined."""
    if not np.all(targets.residents > 0) or not np.all(targets.total_households > 0):
        raise ValueError("each modelled commune needs positive resident and household totals")
    if not (targets.service_jobs > 0).any():
        raise ValueError("no service jobs for activity destinations")
    if (
        not (targets.households.sum(axis=1) > 0).all()
        or not (targets.persons_by_age.sum(axis=1) > 0).all()
    ):
        raise ValueError("empty size or age margin for populated commune")


def work_flows(inputs: Mapping[str, Path], zones: Zones, report: Report) -> WorkFlows:
    """The commuter matrix on today's communes.

    Small routes are published only per canton of work. They lead to an unnamed commune of that
    canton: guessing one would invent a flow, and leaving them out would shorten the ways.
    """
    changes = statistics.commune_changes(inputs[config.CHANGES])
    table = statistics.commuter_matrix(inputs[config.MATRIX], config.MATRIX_YEAR)
    home = _rows(table["home"].to_numpy(), changes, zones)
    table, home = table[home >= 0], home[home >= 0]
    named = (table["work"] != statistics.OTHER_COMMUNES).to_numpy()
    work = _rows(table["work"].to_numpy(), changes, zones)
    canton = table["work_canton"].to_numpy()
    # `77` stands for all cantons too small to be named. A named commune that is not part of this
    # build, as in the offline extract, lies outside.
    known_canton = (canton >= 1) & (canton <= CANTONS)
    in_build = np.isin(canton, zones.canton)
    target = np.where(
        named & (work >= 0),
        work,
        np.where(
            ~named & known_canton & in_build,
            zones.unnamed(np.where(known_canton, canton, 1)),
            zones.outside,
        ),
    )
    flows = (
        pd.DataFrame({"home": home, "work": target, "employees": table["employees"].to_numpy()})
        .groupby(["home", "work"], as_index=False)["employees"]
        .sum()
    )
    missing = np.setdiff1d(np.arange(zones.communes), flows["home"])
    report.check(
        "every commune has published commuters", len(missing) == 0, f"{len(missing)} without"
    )
    employees = flows["employees"].to_numpy()
    if (employees <= 0).any():
        raise ValueError("commuter pairs must have a positive weight")
    report.count(
        "population_work_flows",
        pairs=len(flows),
        employees=int(employees.sum()),
        employees_same_commune=int(employees[flows["home"] == flows["work"]].sum()),
        employees_unnamed_commune=int(
            employees[(flows["work"] >= zones.communes) & (flows["work"] < zones.outside)].sum()
        ),
        employees_outside_model=int(employees[flows["work"] == zones.outside].sum()),
    )
    return WorkFlows(flows["home"].to_numpy(), flows["work"].to_numpy(), employees)


def _rows(numbers: Any, changes: dict[int, int], zones: Zones) -> Any:
    """Zone of each commune number after mergers, or -1 when it is not part of this build."""
    current = np.array([changes.get(int(number), int(number)) for number in numbers])
    place = np.searchsorted(zones.bfs, current).clip(max=zones.communes - 1)
    return np.where(zones.bfs[place] == current, place, -1)


def _sum(values: Any, row: Any, count: int) -> Any:
    """Add merged communes. One missing part makes the sum missing."""
    result = np.zeros((count, *values.shape[1:]))
    np.add.at(result, row[row >= 0], values[row >= 0])
    return result


def _check_cover(row: Any, zones: Zones, name: str, report: Report) -> None:
    missing = np.setdiff1d(np.arange(zones.communes), row)
    report.check(
        f"{name} cover every commune",
        len(missing) == 0,
        f"missing {zones.bfs[missing][:5].tolist()}",
    )
