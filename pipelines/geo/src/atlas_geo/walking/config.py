"""Every number of the walking model that is chosen, and the communes it covers.

`Assumptions` is written into `walks.json`, so the app shows exactly what the build used.
"""

from dataclasses import dataclass
from typing import Literal

# Bump when a rule changes, also one in `profile.py`. Routes are only valid for one version.
PROFILE_VERSION = "1"

# Communes with a walking network, by official number: Baden, Winterthur, Zürich and Zermatt.
REGIONS = (4021, 230, 261, 6300)

Status = Literal["walked", "too_far", "too_near", "no_place"]
STATUSES: tuple[Status, ...] = ("walked", "too_far", "too_near", "no_place")
(WALKED, TOO_FAR, TOO_NEAR, NO_PLACE) = range(4)


@dataclass(frozen=True)
class Assumptions:
    slowest_m_per_s: float = 0.82
    fastest_m_per_s: float = 1.60
    large_road_factor: float = 1.3
    buffer_m: float = 1500.0
    building_radius_m: float = 100.0
    least_buildings: int = 5
    school_distance_m: float = 100.0


NOTES: dict[str, str] = {
    "slowest_m_per_s": "A local trip counts as a walk only if its way fits the planned minutes at "
    "a plausible speed. This is two standard deviations below the mean of 1.34 m/s in Weidmann "
    "(1993), Transporttechnik der Fussgänger, ETH Zürich.",
    "fastest_m_per_s": "The upper end, one standard deviation above the same mean.",
    "large_road_factor": "A metre along a road wider than 6.2 m, a through road or a link "
    "road counts as this many when the way is chosen, because the source does not say whether "
    "there is a pavement. The distance shown is the real one.",
    "buffer_m": "Streets are used up to this distance outside the commune, so that a way may "
    "cross its border.",
    "building_radius_m": "Distance within which buildings are counted around a junction.",
    "least_buildings": "A junction can only stand for a home, workplace, errand or outing if at "
    "least this many ordinary buildings are near. More buildings make it more likely.",
    "school_distance_m": "Greatest distance from school grounds to the junction that stands for "
    "them.",
}

RULES: tuple[str, ...] = (
    "Only trips the population model already has, inside one commune. Their times do not change.",
    "A household, a workplace and a school each get one junction for the whole day. Every errand "
    "and outing gets its own. Junctions are drawn at random and are not addresses.",
    "Each place is drawn once. If the way does not fit the planned time, the trip has no route. "
    "Nothing is drawn again until it fits.",
    "Whoever walks does so at even speed from the planned departure to the planned arrival.",
    "Trips without a route may be made by any means of transport. The share with one is not a "
    "share of walking.",
    "Waiting at crossings, slopes, crowds and shortcuts across squares are not modelled.",
)
