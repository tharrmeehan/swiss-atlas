"""The region, and every number of the road model that is chosen, not observed.

`Assumptions` is written into `full.json`, so the app shows exactly what the build used.
"""

from dataclasses import dataclass, field

# Bump when a rule changes, also one in `profile.py` or `graph.py`. Stored routes and exported keys
# are only valid for one version.
PROFILE_VERSION = "2"
SCENARIO_VERSION = "2"


@dataclass(frozen=True)
class Region:
    """Where residents drive: whole cantons and communes by official number, or everywhere.

    Roads are read `buffer_m` further than the region reaches.
    """

    id: str
    buffer_m: float
    cantons: tuple[int, ...] = ()
    communes: tuple[int, ...] = ()

    @property
    def everywhere(self) -> bool:
        return not self.cantons and not self.communes


SWITZERLAND = Region("switzerland", 3_000.0)
# The commune of the test extract.
HERISAU = Region("herisau", 2_000.0, communes=(3001,))


@dataclass(frozen=True)
class Assumptions:
    # Cars and drivers
    second_car_reluctance: float = 2.4
    most_cars_per_household: int = 4
    adults_among_15_to_24: float = 0.7
    most_likely: float = 0.95

    # Where a drive begins and ends
    building_distance_m: float = 75.0
    anchor_margin: float = 0.2
    straight_line_detour: float = 1.3
    least_distance_m: float = 300.0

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

    # Cars per hour and lane that can leave a road
    lane_capacity: dict[str, float] = field(
        default_factory=lambda: {
            "motorway": 2000.0,
            "expressway": 1900.0,
            "ramp": 1500.0,
            "primary": 1500.0,
            "secondary": 1300.0,
            "tertiary": 1000.0,
            "minor": 800.0,
            "residential": 600.0,
            "living_street": 300.0,
        }
    )
    saturation: float = 1800.0
    green_share: float = 0.5

    # How people get used to the jams
    stages: int = 3
    days_per_stage: int = 4
    rerouted_share: float = 0.6
    aversion_per_minute: float = 0.08
    longest_known_loss_min: float = 30.0


NOTES: dict[str, str] = {
    "second_car_reluctance": "How much rarer each further car of a household is. Chosen so that "
    "about 78% of the households have a car and 29% have two or more, as in the survey.",
    "most_cars_per_household": "No household has more cars than this, nor more than residents aged "
    "15 and over.",
    "adults_among_15_to_24": "Share of this age class that is 18 or older and may drive.",
    "most_likely": "Nobody is more likely than this to take the car.",
    "building_distance_m": "A street counts the ordinary buildings that have no closer street "
    "within this distance. More buildings make it more likely as a place to start or arrive.",
    "anchor_margin": "Cars start and arrive on the street itself, at a random point that keeps "
    "this share of its length from both ends. It is no address.",
    "straight_line_detour": "Distances for the choice of the car are this much longer than the "
    "straight line between both ends.",
    "least_distance_m": "Nobody drives a shorter way than this.",
    "speed_share": "Modelled speed as a share of the mapped speed limit, by kind of road.",
    "speed_without_limit": "Modelled speed in km/h where OpenStreetMap has no limit.",
    "right_turn_s": "Seconds for turning right at a junction.",
    "left_turn_s": "Seconds for turning left at a junction.",
    "sharp_turn_s": "Seconds for a turn of more than 135 degrees.",
    "turning_back_s": "Seconds for turning back, which is only possible at the end of a road.",
    "signal_s": "Average seconds at a traffic signal. Phases are not modelled.",
    "lane_capacity": "Cars per hour that can leave one lane where there is no signal. Usual "
    "planning values, not measured on these roads.",
    "saturation": "Cars per hour that leave one lane while a signal is green, on any road.",
    "green_share": "Share of the time in which a signal is green.",
    "stages": "How often people decide anew whether to take the car, knowing the jams.",
    "days_per_stage": "How often the day is repeated after each decision, so that drivers can find "
    "a way around the jams.",
    "rerouted_share": "Share of the drivers in a jam who look for a new way after the first day of "
    "a stage. It falls from day to day.",
    "aversion_per_minute": "How much less likely a tour is driven for each minute that the average "
    "drive to or from its worst commune loses in jams. The totals of the survey still hold.",
    "longest_known_loss_min": "Longer losses per drive count as this many minutes.",
}

RULES: tuple[str, ...] = (
    "One car stands for one car, and one resident for one resident.",
    "A drive is a trip the population already has. Nobody is added.",
    "A tour goes from home and back home. It is driven as a whole or not at all, by one person.",
    "How likely a tour is driven depends on purpose, age, region, kind of commune and distance. "
    "These shares are fitted to the mobility survey for weekdays.",
    "Private cars registered in a commune are spread over its households. A car can only leave "
    "when it is there.",
    "Cars leave within the planned minute, or when driver and car are back. Who is early waits at "
    "the destination. Who is late shortens the stay.",
    "Drivers know the usual jams and take the quickest way at their time of day. Where jams cost "
    "much time, fewer people take the car, and more do elsewhere.",
    "At the end of a road, cars leave one after the other, at most as many as its lanes let "
    "through. Waiting cars take no room, so a jam does not block the roads behind it.",
    "One-way streets, turn bans, barriers and access rules are followed as mapped. Roads for "
    "destination traffic, private and service roads, and roads whose rule depends on the time are "
    "left out.",
    "Missing: lorries, vans, taxis, foreign cars, through traffic, tours that lead to an unnamed "
    "commune or abroad, passengers, parking, slopes and weather.",
)
