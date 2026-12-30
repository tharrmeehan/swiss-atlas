"""Every number of the model that is chosen, not observed.

`Assumptions` is written into `population.json`, so the app shows exactly what the build used.
"""

from dataclasses import dataclass, field, replace
from typing import Literal

MODEL_VERSION = "2.0"
SEED = 20241231
YEAR = "2024"
MATRIX_YEAR = "2020"

HOUSEHOLDS = "bfs.households"
PERSONS = "bfs.persons-in-households"
CHILDREN = "bfs.children"
JOBS = "bfs.jobs"
CHANGES = "bfs.commune-changes"
MATRIX = "bfs.commuter-matrix"
COMMUTERS = "bfs.commuters"
EMPLOYMENT = "bfs.employment"
COMMUTE_LENGTH = "bfs.commute-length"
HOURLY = "mzmv.hourly-purposes"
WEEKDAY_HOURS = "mzmv.hourly-weekdays"
WEEKDAY_TRIPS = "mzmv.weekday-trips"
MOBILE = "mzmv.mobile-persons"
EDUCATION_TRIPS = "mzmv.education-trips"

Role = Literal[
    "young_child", "pupil", "student", "working_student", "commuter", "other_worker", "not_working"
]
ROLES: tuple[Role, ...] = (
    "young_child",
    "pupil",
    "student",
    "working_student",
    "commuter",
    "other_worker",
    "not_working",
)
(YOUNG_CHILD, PUPIL, STUDENT, WORKING_STUDENT, COMMUTER, OTHER_WORKER, NOT_WORKING) = range(7)

Activity = Literal["home", "work", "education", "errand", "leisure"]
ACTIVITIES: tuple[Activity, ...] = ("home", "work", "education", "errand", "leisure")
(HOME, WORK, EDUCATION, ERRAND, LEISURE) = range(5)


@dataclass(frozen=True)
class Assumptions:
    """Grouped by the step that uses them. Shares are fractions, times are minutes."""

    # Sample
    households_per_record: int = 1
    households_per_sampled_one: int = 50
    suppressed_cell: float = 2.0

    # Roles. No table splits people in education by age, so these shares are estimates.
    education_age_shares: dict[str, float] = field(
        default_factory=lambda: {"15-24": 0.83, "25-34": 0.14, "35-44": 0.03}
    )
    working_student_age_shares: dict[str, float] = field(
        default_factory=lambda: {"15-24": 0.90, "25-34": 0.10}
    )

    # Distance and travel time
    detour: float = 1.3
    minutes_per_km: float = 1.2
    minimum_settlement_km2: float = 0.25
    unknown_distance_km: float = 25.0

    # The working day
    late_shift: float = 0.08
    half_day: float = 0.15
    day_length_correlation: float = 0.5
    lunch_at_home: float = 0.35
    lunch_travel_limit: int = 15
    errand_on_the_way_home: float = 0.15
    school_day_of_working_students: float = 0.30

    # The school day
    pupil_attendance: float = 0.97
    student_attendance: float = 0.85
    pupil_lunch_at_home: float = 0.50
    pupil_half_day: float = 0.25
    student_half_day: float = 0.15

    # Errands and leisure
    evening_out: float = 0.40
    evening_leisure: float = 0.70
    out_of_home_under_65: float = 0.75
    errand_minutes: float = 45.0
    leisure_minutes: float = 105.0

    def but(self, **changes: float) -> "Assumptions":
        return replace(self, **changes)  # type: ignore[arg-type]


NOTES: dict[str, str] = {
    "households_per_record": "One fictional household for each real one, and one resident "
    "for each member.",
    "households_per_sampled_one": "The map and its totals use every fiftieth of these households, "
    "with a weight. Small communes keep at least one per household size, with a smaller weight.",
    "suppressed_cell": "The publisher hides counts from 1 to 3. The model puts 2 in their place "
    "and does not work the hidden number out from totals.",
    "education_age_shares": "How people aged 15 and over in education spread over the age classes.",
    "working_student_age_shares": "The same for people who study and work, such as apprentices.",
    "detour": "Ways are this much longer than the straight line between two settlement centres.",
    "minutes_per_km": "Added travel time per kilometre. The fixed part uses survey means by "
    "purpose. Modelled durations can differ from the survey.",
    "minimum_settlement_km2": "Smallest built-up area used to estimate ways inside a commune.",
    "unknown_distance_km": "Distance where the destination lies outside the modelled area.",
    "late_shift": "Commuters who start around noon and return at night.",
    "half_day": "Commuters who return around noon.",
    "day_length_correlation": "People who leave early tend to return early.",
    "lunch_at_home": "Commuters who go home for lunch, if the way is short.",
    "lunch_travel_limit": "Longest way for lunch at home.",
    "errand_on_the_way_home": "Commuters who stop for an errand on the way home.",
    "school_day_of_working_students": "Working students who are at school that day.",
    "pupil_attendance": "Pupils who go to school that day. All aged 4 to 14 count as pupils.",
    "student_attendance": "People aged 15 and over in education who attend that day.",
    "pupil_lunch_at_home": "Pupils who go home at noon and return for the afternoon.",
    "pupil_half_day": "Pupils without lessons in the afternoon.",
    "student_half_day": "Students who are home by early afternoon.",
    "evening_out": "People who go out again after work or school.",
    "evening_leisure": "Share of leisure among these evening outings; the rest are errands.",
    "out_of_home_under_65": "People under 65 without work or school who leave home that day.",
    "errand_minutes": "Average time spent on an errand.",
    "leisure_minutes": "Average time spent on a leisure activity.",
}

FIXED_RULES: tuple[str, ...] = (
    "The modelled day is one weekday during school term. It is the same for every such date.",
    "Everybody is at home at midnight. Night shifts and nights away are missing.",
    "Pupils go to school in their own commune.",
    "Children under 4 stay at home in the model.",
    "Nobody works after the age of 74.",
    "Errand and leisure destinations are drawn by service jobs and distance.",
    "Errands include business, escort and other trips. A stop on the way home ends the commute; "
    "the final local trip home counts as an errand.",
    "Education destinations from the age of 15 are drawn the same way.",
    "Commuters who live abroad, tourists and residents of institutions are missing.",
)
