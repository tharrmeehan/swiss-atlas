"""The region, and every number of the road model that is chosen, not observed.

`Assumptions` is written into `roads.json`, so the app shows exactly what the build used.
"""

from dataclasses import dataclass, field
from typing import Literal

# Bump when a rule changes, also one in `profile.py` or `graph.py`. Cached routes and exported keys
# are only valid for one version.
PROFILE_VERSION = "1"
SCENARIO_VERSION = "1"

Status = Literal[
    "driving",
    "on_foot",
    "walks_today",
    "leaves_area",
    "not_eligible",
    "not_selected",
    "car_in_use",
    "too_near",
    "no_anchor",
    "unreachable",
    "edge_of_extract",
    "too_late",
]
STATUSES: tuple[Status, ...] = (
    "driving",
    "on_foot",
    "walks_today",
    "leaves_area",
    "not_eligible",
    "not_selected",
    "car_in_use",
    "too_near",
    "no_anchor",
    "unreachable",
    "edge_of_extract",
    "too_late",
)
(
    DRIVING,
    ON_FOOT,
    WALKS_TODAY,
    LEAVES_AREA,
    NOT_ELIGIBLE,
    NOT_SELECTED,
    CAR_IN_USE,
    TOO_NEAR,
    NO_ANCHOR,
    UNREACHABLE,
    EDGE_OF_EXTRACT,
    TOO_LATE,
) = range(len(STATUSES))
# Wanted a car and got no usable route. The others were never meant to be driven here.
UNRESOLVED = (NO_ANCHOR, UNREACHABLE, EDGE_OF_EXTRACT, TOO_LATE)


@dataclass(frozen=True)
class Bottleneck:
    """Outlets with a limited capacity: every carriageway of one named place, by OSM way."""

    name: str
    ways: tuple[int, ...]
    vehicles_per_hour: int


@dataclass(frozen=True)
class Region:
    """Whole cantons and single communes, by official number. Roads are read `buffer_m` further."""

    id: str
    buffer_m: float
    cantons: tuple[int, ...] = ()
    communes: tuple[int, ...] = ()
    bottleneck: Bottleneck | None = None


# The three tubes of the motorway between Mägenwil and Baden. The limit is made up: it is low enough
# for a queue among one car per record, and says nothing about the real tunnel.
AARGAU = Region(
    "aargau",
    15_000.0,
    cantons=(19,),
    bottleneck=Bottleneck("the Baregg tunnel", (14999461, 132581198, 132581199), 40),
)

# The commune of the test extract.
HERISAU = Region(
    "herisau",
    2_000.0,
    communes=(3001,),
    bottleneck=Bottleneck("Degersheimerstrasse", (157547784,), 40),
)


@dataclass(frozen=True)
class Assumptions:
    # Who drives
    youngest_age_band: int = 2
    tour_share: float = 0.5
    cars_per_household: int = 1
    least_distance_m: float = 500.0
    reserve_s: float = 60.0

    # Where a drive begins and ends
    building_distance_m: float = 75.0
    anchor_margin: float = 0.2

    # Speed as a share of the limit, and km/h where no limit is mapped
    speed_share: dict[str, float] = field(
        default_factory=lambda: {
            "motorway": 0.92,
            "expressway": 0.90,
            "ramp": 0.70,
            "primary": 0.80,
            "secondary": 0.78,
            "tertiary": 0.74,
            "minor": 0.68,
            "residential": 0.66,
            "living_street": 0.70,
        }
    )
    speed_without_limit: dict[str, float] = field(
        default_factory=lambda: {
            "motorway": 100.0,
            "expressway": 75.0,
            "ramp": 45.0,
            "primary": 45.0,
            "secondary": 42.0,
            "tertiary": 38.0,
            "minor": 32.0,
            "residential": 24.0,
            "living_street": 14.0,
        }
    )

    # Seconds lost at junctions
    right_turn_s: float = 2.0
    left_turn_s: float = 4.0
    sharp_turn_s: float = 6.0
    turning_back_s: float = 15.0
    signal_s: float = 12.0

    # A route that comes this close to the edge of the extract may only exist because of the cut
    edge_strip_m: float = 1000.0


NOTES: dict[str, str] = {
    "youngest_age_band": "Residents from this age class on may be given a car: 25 years and over. "
    "It is the first class in which everybody is of legal age. Nothing is known about licences.",
    "tour_share": "Share of the possible tours that is driven, drawn at random. An illustration, "
    "not a share of people who drive.",
    "cars_per_household": "Cars of a household that takes part. Real ownership is not in the "
    "model. Whoever leaves first takes the car.",
    "least_distance_m": "Tours with a shorter drive than this are left alone.",
    "reserve_s": "Seconds a drive has to leave before the planned arrival, for parking and the way "
    "to the door. Neither is modelled.",
    "building_distance_m": "A street counts the ordinary buildings that have no closer street "
    "within this distance. More buildings make it more likely as a place to start or arrive.",
    "anchor_margin": "Cars start and arrive on the street itself, at a random point that keeps "
    "this share of its length from both ends. It is no address.",
    "speed_share": "Modelled speed as a share of the mapped speed limit, by kind of road.",
    "speed_without_limit": "Modelled speed in km/h where OpenStreetMap has no limit.",
    "right_turn_s": "Seconds for turning right at a junction.",
    "left_turn_s": "Seconds for turning left at a junction.",
    "sharp_turn_s": "Seconds for a turn of more than 135 degrees.",
    "turning_back_s": "Seconds for turning back, which is only possible at the end of a road.",
    "signal_s": "Average seconds at a traffic signal. Phases are not modelled.",
    "edge_strip_m": "A route that comes this close to the edge of the road extract is refused, "
    "because a better one may lie outside.",
}

RULES: tuple[str, ...] = (
    "A drive is a trip the population already has. Nobody is added, and no planned time changes.",
    "Only tours that begin and end at home, stay inside the region and contain no walk. The whole "
    "tour is driven, or none of it.",
    "A car leaves at the planned departure and drives freely. Who arrives early waits at the "
    "destination until the planned arrival. A drive that leaves no reserve is refused.",
    "A household has one car. It stands where it was left, and the next tour starts from there.",
    "Every record is one simulated car, whatever its weight. Counts say nothing about real "
    "traffic.",
    "One-way streets, turn bans, barriers and access rules are followed as mapped. Roads for "
    "destination traffic, private and service roads, and roads whose rule depends on the time are "
    "left out.",
    "Speeds are modelled. Curves, slopes, weather, other cars and parking are missing.",
)
