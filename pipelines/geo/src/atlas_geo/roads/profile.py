"""What a car may use, and how fast, read from the tags of OpenStreetMap.

Where a tag leaves doubt, a road is left out rather than let in. People on foot have a profile of
their own in `walking/profile.py`; neither may be used for the other.
"""

import math
import re
from collections.abc import Mapping
from typing import Literal

from atlas_geo.roads.config import Assumptions

Tags = Mapping[str, str]

# `highway` → kind. Motorway-like ramps and links between ordinary roads differ in speed only.
KINDS = {
    "motorway": "motorway",
    "motorway_link": "ramp",
    "trunk": "expressway",
    "trunk_link": "ramp",
    "primary": "primary",
    "primary_link": "primary",
    "secondary": "secondary",
    "secondary_link": "secondary",
    "tertiary": "tertiary",
    "tertiary_link": "tertiary",
    "unclassified": "minor",
    "residential": "residential",
    "living_street": "living_street",
}
KIND_ORDER = tuple(dict.fromkeys(KINDS.values()))
# Kinds along which people live and work. Nobody parks on a main road or a ramp.
LOCAL = frozenset({"tertiary", "minor", "residential", "living_street"})
_REFUSED = {
    "service": "service road",
    "track": "track",
    "pedestrian": "pedestrian area",
    "busway": "for buses only",
    "road": "class not recorded",
}

# From the most specific rule to the most general. The first one present decides.
_ACCESS = ("motorcar", "motor_vehicle", "vehicle", "access")
_OPEN = frozenset({"yes", "permissive", "designated", "official"})
_DESTINATION = frozenset({"destination", "customers", "delivery", "residents"})

# Barriers a car passes unless a tag says otherwise. Everything else blocks: a gate without a tag
# may well be locked.
_PASSABLE = frozenset(
    {"kerb", "cattle_grid", "border_control", "toll_booth", "entrance", "sally_port", "no"}
)

_ONE_WAY = {"yes": 1, "true": 1, "1": 1, "-1": -1, "reverse": -1, "no": 0, "false": 0, "0": 0}

Direction = Literal["forward", "backward"]
# What may follow a key and still concern a car, as in `oneway:motor_vehicle:conditional`.
_CONCERNS_CARS = frozenset({"forward", "backward", "motorcar", "motor_vehicle", "vehicle"})


def _rule(tags: Tags, direction: Direction | None) -> str:
    """Why a car must not pass, or an empty text."""
    for key in _ACCESS:
        value = tags.get(f"{key}:{direction}", tags.get(key)) if direction else tags.get(key)
        if value is None:
            continue
        values = {part.strip() for part in value.split(";")}
        if values <= _OPEN:
            return ""
        return "destination traffic only" if values & _DESTINATION else "access restricted"
    return ""


def _by_the_clock(key: str) -> bool:
    """Whether a tag opens, closes or turns a road for cars at certain times."""
    base, *rest = key.split(":")
    return (
        base in (*_ACCESS, "oneway")
        and rest[-1:] == ["conditional"]
        and _CONCERNS_CARS.issuperset(rest[:-1])
    )


def refusal(tags: Tags) -> str:
    """Why a way is not part of the network in either direction, or an empty text."""
    highway = tags["highway"]
    if highway in _REFUSED:
        return _REFUSED[highway]
    if highway not in KINDS:
        raise KeyError(f"no driving rule for highway={highway}")
    if any(map(_by_the_clock, tags)):
        return "depends on time"
    if one_way(tags) is None:
        return "direction changes"
    forward, backward = (_rule(tags, direction) for direction in ("forward", "backward"))
    return forward if forward and backward else ""


def directions(tags: Tags) -> tuple[bool, bool]:
    """Whether a car may use an admitted way as drawn, and against it."""
    way = one_way(tags)
    return (
        way != -1 and not _rule(tags, "forward"),
        way != 1 and not _rule(tags, "backward"),
    )


def one_way(tags: Tags) -> int | None:
    """1 as drawn, -1 against it, 0 both. None where it changes, as in a reversible lane."""
    keys = ("oneway:motorcar", "oneway:motor_vehicle", "oneway:vehicle", "oneway")
    value = next((tags[key] for key in keys if key in tags), None)
    if value is not None:
        return _ONE_WAY.get(value)
    implied = tags.get("junction") in ("roundabout", "circular") or tags["highway"] == "motorway"
    return int(implied)


def blocks(point: Tags) -> bool:
    """Whether a car cannot pass a point of a road."""
    barrier = point.get("barrier")
    if barrier is None:
        return False
    if any(key in point for key in _ACCESS):
        return _rule(point, None) != ""
    return barrier not in _PASSABLE


def signals(point: Tags) -> tuple[bool, bool]:
    """Whether a traffic signal stops cars that follow the way as drawn, and against it."""
    if point.get("highway") != "traffic_signals":
        return False, False
    direction = point.get("traffic_signals:direction", point.get("direction", "both"))
    return direction != "backward", direction != "forward"


_NUMBER = re.compile(r"^(\d+(?:\.\d+)?)( ?mph)?$")
# Implied limits, as written in Switzerland and at its borders. A zone names its own number.
_IMPLIED = {
    "CH:urban": 50,
    "CH:rural": 80,
    "CH:trunk": 100,
    "CH:motorway": 120,
    "DE:urban": 50,
    "DE:rural": 100,
    "FR:urban": 50,
    "FR:rural": 80,
    "AT:urban": 50,
    "AT:rural": 100,
}
_ZONE = re.compile(r"^[A-Z]{2}:zone:?(\d+)$")


def limit(tags: Tags, direction: Direction) -> int | None:
    """The mapped speed limit in km/h. None where there is none, or none a number stands for."""
    for key in (f"maxspeed:{direction}", "maxspeed", "maxspeed:type", "source:maxspeed"):
        value = tags.get(key, "")
        if number := _NUMBER.match(value):
            speed = float(number[1]) * (1.609344 if number[2] else 1.0)
            return round(speed) or None
        if value in _IMPLIED:
            return _IMPLIED[value]
        if zone := _ZONE.match(value):
            return int(zone[1]) or None
    return None


def speed(kind: str, limited: int | None, assumptions: Assumptions) -> float:
    """Expected speed on a free road in km/h."""
    if limited is None:
        return assumptions.speed_without_limit[kind]
    return limited * assumptions.speed_share[kind]


def lanes(tags: Tags, kind: str, allowed: tuple[bool, bool]) -> tuple[int, int]:
    """Lanes for cars in each direction. Without a tag, a motorway has two and other roads one."""
    result = []
    for direction in ("forward", "backward"):
        tagged = tags.get(f"lanes:{direction}", "")
        both = tags.get("lanes", "")
        if tagged.isdigit():
            count = int(tagged)
        elif both.isdigit():
            count = int(both) if sum(allowed) == 1 else int(both) // 2
        else:
            count = 2 if kind == "motorway" else 1
        result.append(min(max(count, 1), 6))
    return result[0], result[1]


def turn_seconds(before: float, after: float, assumptions: Assumptions) -> float:
    """Time lost by turning at a junction. Headings are in degrees, clockwise."""
    turn = (after - before + 180) % 360 - 180
    if abs(turn) > 135:
        return assumptions.sharp_turn_s
    if math.fabs(turn) < 45:
        return 0.0
    return assumptions.right_turn_s if turn > 0 else assumptions.left_turn_s
