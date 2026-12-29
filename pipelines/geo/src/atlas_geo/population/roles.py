"""What each resident does on a weekday, from survey totals by canton and age."""

from typing import Any

import numpy as np

from atlas_geo.adapters.statistics import AGE_BANDS
from atlas_geo.population.config import (
    COMMUTER,
    NOT_WORKING,
    OTHER_WORKER,
    PUPIL,
    ROLES,
    STUDENT,
    WORKING_STUDENT,
    YOUNG_CHILD,
    Assumptions,
)
from atlas_geo.population.draws import stratified, uniform
from atlas_geo.population.households import WEIGHT_UNIT, Population
from atlas_geo.population.targets import Targets
from atlas_geo.population.zones import Zones
from atlas_geo.report import Report

# The survey groups ages more coarsely. Within a group, everyone gets the same rate, except that
# the employed aged 65 and over are all taken to be younger than 75.
_SURVEY_AGE = {
    "15-24": "15-24",
    "25-34": "25-44",
    "35-44": "25-44",
    "45-54": "45-64",
    "55-64": "45-64",
}
_LAST_WORKING_AGE = "65-74"


def assign(
    zones: Zones,
    targets: Targets,
    population: Population,
    assumptions: Assumptions,
    seed: int,
    report: Report,
) -> Any:
    canton = zones.canton[population.zone]
    group = canton * 100 + population.age
    position = stratified(
        uniform(seed, "role", population.key),
        group,
        population.household_weight[population.household],
    )
    role = np.full(len(group), NOT_WORKING)
    squeezed = 0.0
    for number in np.unique(canton):
        residents = np.array(
            [
                population.weight[(canton == number) & (population.age == age)].sum() / WEIGHT_UNIT
                for age in range(len(AGE_BANDS))
            ]
        )
        shares, over = _shares(int(number), residents, zones, targets, assumptions)
        squeezed += over
        for age in range(len(AGE_BANDS)):
            here = np.flatnonzero((canton == number) & (population.age == age))
            edges = np.cumsum(shares[age])[:-1]
            role[here] = np.searchsorted(edges, position[here], side="right")
    report.count(
        "population_roles",
        **{
            name: round(float(population.weight[role == index].sum()) / WEIGHT_UNIT)
            for index, name in enumerate(ROLES)
        },
        workers_without_commute_counted_as_students=round(squeezed),
    )
    return role


def _shares(
    canton: int, residents: Any, zones: Zones, targets: Targets, assumptions: Assumptions
) -> tuple[Any, float]:
    """Share of every role by age class. Second value: workers for whom no resident was left."""
    survey = targets.commuters.loc[canton]
    # The survey counts residents in private households like the model, up to its own rounding.
    scale = residents[1:].sum() / survey["persons_15_plus"]
    students = survey["education_commuters"] * scale
    both = (survey["work_commuters"] + survey["education_commuters"] - survey["commuters"]) * scale
    commuting = survey["work_commuters"] / survey["employed"]

    shares = np.zeros((len(AGE_BANDS), len(ROLES)))
    school = float(targets.school_age[zones.canton == canton][0])
    shares[0, PUPIL], shares[0, YOUNG_CHILD] = school, 1 - school
    over = 0.0
    for index, age in enumerate(AGE_BANDS[1:], start=1):
        if residents[index] == 0:
            shares[index, NOT_WORKING] = 1
            continue
        if age in _SURVEY_AGE:
            row = targets.employment.loc[(canton, _SURVEY_AGE[age])]
            employed = row["employed"] / row["persons"]
        elif age == _LAST_WORKING_AGE:
            row = targets.employment.loc[(canton, "65+")]
            old = residents[index:].sum()
            employed = row["employed"] / row["persons"] * old / residents[index]
        else:
            employed = 0.0
        studying = assumptions.education_age_shares.get(age, 0.0) * students / residents[index]
        working_student = (
            assumptions.working_student_age_shares.get(age, 0.0) * both / residents[index]
        )
        shares[index, WORKING_STUDENT] = working_student
        shares[index, STUDENT] = max(0.0, studying - working_student)
        shares[index, COMMUTER] = max(0.0, employed * commuting - working_student)
        free = max(0.0, 1 - shares[index].sum())
        shares[index, OTHER_WORKER] = min(free, employed * (1 - commuting))
        over += (employed * (1 - commuting) - shares[index, OTHER_WORKER]) * residents[index]
        shares[index, NOT_WORKING] = max(0.0, 1 - shares[index].sum())
        shares[index] /= shares[index].sum()
    return shares, over
