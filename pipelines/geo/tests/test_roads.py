"""Cars: what they may use, how roads connect, which way is quickest, who drives, and the files."""

import heapq
from collections.abc import Mapping
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest
import shapely
from pyproj import Transformer
from test_transit import read
from test_walking import ERRAND, HOME, WORK, day, people

from atlas_geo import paths
from atlas_geo.adapters import osm
from atlas_geo.adapters.osm import Restriction, RoadData, Way
from atlas_geo.contracts import Catalog, RoadManifest
from atlas_geo.roads import (
    anchors,
    build,
    config,
    drivers,
    export,
    graph,
    legs,
    profile,
    search,
    survey,
    traffic,
)
from atlas_geo.roads.config import Assumptions
from atlas_geo.roads.search import Points

Built = tuple[Path, Catalog]
A = Assumptions()
# 100 m on a residential street with a limit of 50 km/h, driven at 66% of it.
STREET = {"highway": "residential", "maxspeed": "50"}
STREET_100_MS = 10_909
_DEGREES = Transformer.from_crs("EPSG:2056", "EPSG:4326", always_xy=True)


def roads(
    places: Mapping[int, tuple[float, float]],
    ways: Mapping[int, tuple[list[int], dict[str, str]]],
    points: Mapping[int, dict[str, str]] | None = None,
    rules: list[Restriction] | None = None,
) -> graph.RoadNetwork:
    """A small network. Places are metres east and north of a point near Mägenwil."""
    position = {
        node: _DEGREES.transform(2_658_000 + x, 1_251_000 + y) for node, (x, y) in places.items()
    }
    data = RoadData(
        ways=[Way(number, tuple(nodes), STREET | tags) for number, (nodes, tags) in ways.items()],
        position=position,
        points=dict(points or {}),
        restrictions=rules or [],
    )
    return graph.build(data, A)


def rule(kind: str, origin: int, via: int | list[int], target: int, **tags: str) -> Restriction:
    nodes, ways = ((via,), ()) if isinstance(via, int) else ((), tuple(via))
    tags = {key.replace("__", ":"): value for key, value in tags.items()}
    return Restriction(1, {"restriction": kind} | tags, (origin,), (target,), nodes, ways)


def segment(network: graph.RoadNetwork, way: int, piece: int = 0) -> int:
    return int(np.flatnonzero(network.segments.way == way)[piece])


def drive(
    network: graph.RoadNetwork, start: tuple[int, int], end: tuple[int, int]
) -> tuple[list[str], int]:
    """Keys of the edges between two places (way, thousandths), and milliseconds."""
    a, b = (Points(np.array([segment(network, way)]), np.array([at])) for way, at in (start, end))
    route = search.search(network, a, b)
    spent = int((search.driving_ms(network, route) + route.lost).sum())
    return [network.segments.key(edge) for edge in route.edge], spent


def ways_of(keys: list[str]) -> list[int]:
    return [int(key.split("/")[0]) for key in keys]


# --- what a car may use -----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("tags", "reason"),
    [
        ({}, ""),
        ({"highway": "motorway"}, ""),
        ({"access": "permissive"}, ""),
        # The more specific rule wins, whichever way round.
        ({"access": "no", "motor_vehicle": "yes"}, ""),
        ({"access": "yes", "motorcar": "no"}, "access restricted"),
        ({"access": "private"}, "access restricted"),
        ({"motor_vehicle": "agricultural;forestry"}, "access restricted"),
        ({"vehicle": "destination"}, "destination traffic only"),
        ({"motor_vehicle": "agricultural;destination"}, "destination traffic only"),
        ({"motor_vehicle": "delivery"}, "destination traffic only"),
        ({"highway": "service"}, "service road"),
        ({"highway": "track", "motor_vehicle": "yes"}, "track"),
        ({"highway": "pedestrian"}, "pedestrian area"),
        ({"highway": "busway"}, "for buses only"),
        ({"motorcar:conditional": "no @ (22:00-05:00)"}, "depends on time"),
        ({"oneway:conditional": "yes @ (Sa,Su)"}, "depends on time"),
        ({"motor_vehicle:forward:conditional": "no @ (Mo-Fr)"}, "depends on time"),
        ({"vehicle:backward:conditional": "no @ (Mo-Fr)"}, "depends on time"),
        ({"oneway:motor_vehicle:conditional": "yes @ (06:00-09:00)"}, "depends on time"),
        # Lorries and bicycles have rules of their own.
        ({"motor_vehicle:hgv:conditional": "no @ (Su)"}, ""),
        ({"oneway:bicycle:conditional": "no @ (Su)"}, ""),
        ({"oneway": "alternating"}, "direction changes"),
        ({"vehicle:forward": "no", "vehicle:backward": "no"}, "access restricted"),
        ({"vehicle:backward": "no"}, ""),
        # A limit that depends on the hour does not close a road.
        ({"maxspeed:conditional": "30 @ (22:00-06:00)"}, ""),
    ],
)
def test_access(tags: dict[str, str], reason: str) -> None:
    assert profile.refusal(STREET | tags) == reason


def test_a_class_without_a_rule_is_an_error() -> None:
    with pytest.raises(KeyError, match="footway"):
        profile.refusal({"highway": "footway"})


@pytest.mark.parametrize(
    ("tags", "allowed"),
    [
        ({}, (True, True)),
        ({"oneway": "yes"}, (True, False)),
        ({"oneway": "-1"}, (False, True)),
        ({"junction": "roundabout"}, (True, False)),
        ({"junction": "roundabout", "oneway": "no"}, (True, True)),
        ({"highway": "motorway"}, (True, False)),
        ({"highway": "motorway_link"}, (True, True)),
        ({"motor_vehicle:backward": "destination"}, (True, False)),
        ({"oneway:vehicle": "yes"}, (True, False)),
        # Bicycles may go both ways. Cars may not.
        ({"oneway": "yes", "oneway:bicycle": "no"}, (True, False)),
    ],
)
def test_directions(tags: dict[str, str], allowed: tuple[bool, bool]) -> None:
    assert profile.directions(STREET | tags) == allowed


@pytest.mark.parametrize(
    ("tags", "limits"),
    [
        ({"maxspeed": "80"}, (80, 80)),
        ({"maxspeed": "80", "maxspeed:backward": "60"}, (80, 60)),
        ({"maxspeed": "50 mph"}, (80, 80)),
        ({"maxspeed": "CH:rural"}, (80, 80)),
        ({"maxspeed:type": "CH:zone30"}, (30, 30)),
        ({"maxspeed": "signals"}, (None, None)),
        ({}, (None, None)),
    ],
)
def test_limits_are_read_and_never_guessed(
    tags: dict[str, str], limits: tuple[int | None, int | None]
) -> None:
    assert (profile.limit(tags, "forward"), profile.limit(tags, "backward")) == limits


@pytest.mark.parametrize(
    ("point", "blocked"),
    [
        ({"highway": "crossing"}, False),
        ({"barrier": "kerb"}, False),
        ({"barrier": "gate"}, True),
        ({"barrier": "gate", "access": "yes"}, False),
        ({"barrier": "bollard"}, True),
        ({"barrier": "border_control", "motor_vehicle": "no"}, True),
    ],
)
def test_barriers(point: dict[str, str], blocked: bool) -> None:
    assert profile.blocks(point) is blocked


# --- how roads connect ------------------------------------------------------------------------


# A block of four streets, 100 m each: 1 → 2 → 3 → 4 → 1, and a dead end from 1.
BLOCK = {1: (0, 0), 2: (100, 0), 3: (100, 100), 4: (0, 100), 5: (-100, 0)}


def block(south: dict[str, str] | None = None, **options: Any) -> graph.RoadNetwork:
    return roads(
        BLOCK,
        {
            10: ([1, 2], south or {}),
            20: ([2, 3], {}),
            30: ([3, 4], {}),
            40: ([4, 1], {}),
            50: ([5, 1], {}),
        },
        **options,
    )


def test_costs_by_hand() -> None:
    """Half a street, a whole one, and half a street again. Halves are cut off, not rounded."""
    network = block()
    keys, spent = drive(network, (50, 500), (20, 500))
    assert keys == ["50/0-1", "10/0-1", "20/0-1"]
    # 50 → 10 goes straight on at a junction of three. 10 → 20 is a bend without a choice.
    assert spent == 5_455 + STREET_100_MS + 5_454
    # From 40 into the dead end is a right turn at the junction, 2 seconds.
    assert drive(network, (40, 500), (50, 500))[1] == 5_455 + 2_000 + 5_454


def test_a_one_way_street_is_driven_around_on_the_way_back() -> None:
    network = block({"oneway": "yes"})
    assert ways_of(drive(network, (50, 500), (20, 500))[0]) == [50, 10, 20]
    assert ways_of(drive(network, (20, 500), (50, 500))[0]) == [20, 30, 40, 50]


def test_a_street_against_its_drawing() -> None:
    network = block({"oneway": "-1"})
    assert ways_of(drive(network, (20, 500), (50, 500))[0]) == [20, 10, 50]
    assert ways_of(drive(network, (50, 500), (20, 500))[0]) == [50, 40, 30, 20]


def test_a_roundabout_is_driven_one_way() -> None:
    ring = {1: (0, -20), 2: (20, 0), 3: (0, 20), 4: (-20, 0), 5: (0, -200), 6: (-200, 0)}
    network = roads(
        ring,
        {
            1: ([1, 2, 3, 4, 1], {"junction": "roundabout"}),
            2: ([5, 1], {}),
            3: ([4, 6], {}),
        },
    )
    there, back = drive(network, (2, 500), (3, 500))[0], drive(network, (3, 500), (2, 500))[0]
    assert there == ["2/0-1", "1/0-3", "3/0-1"]
    assert back == ["3/1-0", "1/3-4", "2/1-0"]


def test_a_banned_turn_is_avoided() -> None:
    free = drive(block(), (50, 500), (40, 500))[0]
    assert ways_of(free) == [50, 40]
    banned = drive(block(rules=[rule("no_left_turn", 50, 1, 40)]), (50, 500), (40, 500))[0]
    assert ways_of(banned) == [50, 10, 20, 30, 40]


@pytest.mark.parametrize(
    ("tags", "holds"),
    [
        ({}, True),
        ({"except": "bus;motorcar"}, False),
        ({"except": "bicycle"}, True),
        # Only at certain hours: taken as permanent.
        ({"hour_on": "06:00", "hour_off": "09:00"}, True),
    ],
)
def test_whom_a_ban_concerns(tags: dict[str, str], holds: bool) -> None:
    network = block(rules=[rule("no_left_turn", 50, 1, 40, **tags)])
    assert (ways_of(drive(network, (50, 500), (40, 500))[0]) == [50, 40]) is not holds


def test_a_ban_for_lorries_or_at_night() -> None:
    lorries = Restriction(1, {"restriction:hgv": "no_left_turn"}, (50,), (40,), (1,), ())
    night = Restriction(
        1, {"restriction:conditional": "no_left_turn @ (21:30-05:30)"}, (50,), (40,), (1,), ()
    )
    assert ways_of(drive(block(rules=[lorries]), (50, 500), (40, 500))[0]) == [50, 40]
    network = block(rules=[night])
    assert len(drive(network, (50, 500), (40, 500))[0]) == 5
    assert network.counts["turn_rules"] == {"applied": 1, "taken_as_permanent": 1}


def test_a_mandatory_turn_rules_out_all_others() -> None:
    network = block(rules=[rule("only_straight_on", 50, 1, 10)])
    assert ways_of(drive(network, (50, 500), (40, 500))[0]) == [50, 10, 20, 30, 40]
    assert ways_of(drive(network, (50, 500), (20, 500))[0]) == [50, 10, 20]


def test_a_mandatory_turn_into_a_closed_road_leaves_no_way() -> None:
    """The sign sends cars into a road they may not use. No other turn becomes legal by that."""
    places = BLOCK | {6: (0, -100)}
    ways = {
        10: ([1, 2], {}),
        40: ([4, 1], {}),
        50: ([5, 1], {}),
        60: ([1, 6], {"highway": "service"}),
    }
    sent = roads(places, ways, rules=[rule("only_right_turn", 50, 1, 60)])
    assert drive(sent, (50, 500), (10, 500)) == ([], 0)
    assert ways_of(drive(sent, (40, 500), (10, 500))[0]) == [40, 10]
    # A rule whose road does not even begin there is a mistake of the source.
    wrong = block(rules=[rule("only_straight_on", 50, 1, 30)])
    assert ways_of(drive(wrong, (50, 500), (10, 500))[0]) == [50, 10]
    assert wrong.counts["turn_rules"] == {"without_effect": 1}


def test_a_ban_over_a_connecting_street_only_holds_for_who_came_that_way() -> None:
    """From 50 over 10 into 20 is banned. From 40 over 10 it is not."""
    places = BLOCK | {6: (200, 0), 7: (200, 100)}
    ways = {
        10: ([1, 2], {}),
        20: ([2, 3], {}),
        30: ([3, 4], {}),
        40: ([4, 1], {}),
        50: ([5, 1], {}),
        60: ([2, 6], {}),
        70: ([6, 7, 3], {}),
    }
    banned = roads(places, ways, rules=[rule("no_left_turn", 50, [10], 20)])
    # 40 and 30 lead there as well, and that is allowed.
    assert ways_of(drive(banned, (50, 500), (20, 100))[0]) == [50, 40, 30, 20]
    assert ways_of(drive(banned, (40, 900), (20, 100))[0]) == [40, 10, 20]
    assert ways_of(drive(banned, (50, 500), (60, 500))[0]) == [50, 10, 60]
    assert banned.counts["states"] == banned.counts["segments"] * 2 + 1
    only = roads(places, ways, rules=[rule("only_straight_on", 50, [10], 60)])
    # Mandatory from the first junction on: neither 40 nor 20 may be taken on the way.
    assert ways_of(drive(only, (50, 500), (20, 100))[0]) == [50, 10, 60, 70, 20]
    assert ways_of(drive(only, (40, 900), (20, 100))[0]) == [40, 10, 20]
    # Over two connecting streets, the junction between them is no way out either.
    longer = roads(places, ways, rules=[rule("only_left_turn", 50, [10, 20], 30)])
    assert ways_of(drive(longer, (50, 500), (60, 500))[0]) == [50, 10, 20, 30, 40, 10, 60]


def test_a_ban_on_turning_back_does_not_block_the_way_ahead() -> None:
    network = block(
        points={}, rules=[Restriction(1, {"restriction": "no_u_turn"}, (10,), (10,), (2,), ())]
    )
    assert ways_of(drive(network, (10, 500), (20, 500))[0]) == [10, 20]


def test_cars_turn_back_only_where_a_road_ends() -> None:
    """From 10 into 50 is banned. The junction ahead is no place to turn, the end of 30 is."""
    network = roads(
        {1: (-100, 0), 2: (0, 0), 3: (100, 0), 4: (200, 0), 5: (0, -100), 6: (100, 100)},
        {
            10: ([1, 2], {}),
            20: ([2, 3], {}),
            30: ([3, 4], {}),
            50: ([2, 5], {}),
            60: ([3, 6], {}),
        },
        rules=[rule("no_right_turn", 10, 2, 50)],
    )
    keys, spent = drive(network, (10, 500), (50, 500))
    assert keys == ["10/0-1", "20/0-1", "30/0-1", "30/1-0", "20/1-0", "50/0-1"]
    # Fifteen seconds for turning back, four for the left turn into 50.
    assert spent == 5_455 + 4 * STREET_100_MS + 15_000 + 4_000 + 5_454


def test_along_a_street_and_round_the_block() -> None:
    keys, spent = drive(block(), (50, 500), (50, 200))
    assert keys == ["50/1-0"] and spent == STREET_100_MS * 800 // 1000 - STREET_100_MS // 2
    one_way = block({"oneway": "yes"})
    assert ways_of(drive(one_way, (10, 500), (10, 200))[0]) == [10, 20, 30, 40, 10]
    # Who is there already does not drive.
    assert drive(one_way, (10, 500), (10, 500))[1] == 0


@pytest.mark.parametrize(
    ("heading", "seconds"), [(0, 0), (30, 0), (90, 2), (270, 4), (160, 6), (200, 6)]
)
def test_turning_left_takes_longer_than_right(heading: float, seconds: float) -> None:
    assert profile.turn_seconds(0, heading, A) == seconds
    assert profile.turn_seconds(300, heading + 300, A) == seconds


def test_a_bridge_does_not_meet_the_road_below() -> None:
    network = roads(
        {1: (0, 0), 2: (200, 0), 3: (100, -100), 4: (100, 100), 5: (200, -100)},
        {
            1: ([1, 2], {"bridge": "yes", "layer": "1"}),
            2: ([3, 4], {}),
            3: ([2, 5], {}),
            4: ([5, 3], {}),
        },
    )
    assert ways_of(drive(network, (1, 100), (2, 900))[0]) == [1, 3, 4, 2]


def test_a_barrier_closes_a_road_but_not_its_two_sides() -> None:
    places = BLOCK | {6: (50, 0)}
    ways = {10: ([1, 6, 2], {}), 20: ([2, 3], {}), 30: ([3, 4], {}), 40: ([4, 1], {})}
    free = roads(places, ways, points={6: {"barrier": "kerb"}})
    shut = roads(places, ways, points={6: {"barrier": "bollard"}})
    assert free.counts["segments"] == 4 and shut.counts["segments"] == 5
    assert drive(free, (10, 100), (20, 500))[0] == ["10/0-2", "20/0-1"]
    # The first piece now ends at the bollard, so the car goes round.
    keys, _ = drive(shut, (10, 100), (20, 500))
    assert ways_of(keys) == [10, 40, 30, 20] and keys[0] == "10/1-0"
    assert shut.counts["blocking_points"] == 1


@pytest.mark.parametrize(
    ("direction", "there", "back"),
    [({}, 12_000, 12_000), ({"traffic_signals:direction": "forward"}, 12_000, 0)],
)
def test_a_signal_costs_time_in_the_directions_it_faces(
    direction: dict[str, str], there: int, back: int
) -> None:
    places = {1: (0, 0), 2: (100, 0), 3: (200, 0)}
    plain = roads(places, {1: ([1, 2, 3], {})})
    lit = roads(
        places, {1: ([1, 2, 3], {})}, points={2: {"highway": "traffic_signals"} | direction}
    )
    whole = drive(plain, (1, 0), (1, 1000))[1]

    def through(start: int, end: int) -> int:
        a = Points(np.array([start]), np.array([0 if start < end else 1000]))
        b = Points(np.array([end]), np.array([1000 if start < end else 0]))
        route = search.search(lit, a, b)
        return int((search.driving_ms(lit, route) + route.lost).sum())

    assert through(0, 1) == pytest.approx(whole + there, abs=1)
    assert through(1, 0) == pytest.approx(whole + back, abs=1)


def test_parallel_and_opposite_edges_have_names_of_their_own() -> None:
    network = roads(
        {1: (0, 0), 2: (100, 0), 3: (50, 40)},
        {1: ([1, 2], {}), 2: ([1, 3, 2], {}), 3: ([1, 2, 1], {})},
    )
    keys = [network.segments.key(edge) for edge in range(len(network.segments) * 2)]
    assert len(set(keys)) == len(keys) == 8
    assert {"1/0-1", "1/1-0", "2/0-2", "3/0-1", "3/1-2"} <= set(keys)


def test_separate_parts_are_neither_joined_nor_used() -> None:
    network = roads(
        BLOCK | {8: (500, 500), 9: (600, 500)},
        {
            10: ([1, 2], {}),
            20: ([2, 3], {}),
            30: ([3, 4], {}),
            40: ([4, 1], {}),
            90: ([8, 9], {}),
        },
    )
    assert drive(network, (10, 500), (90, 500)) == ([], 0)
    assert not network.connected[segment(network, 90) * 2]
    assert network.connected[segment(network, 10) * 2]


# --- the quickest way -------------------------------------------------------------------------


def test_along_one_street() -> None:
    network = block({"oneway": "yes"})
    keys, spent = drive(network, (10, 200), (10, 700))
    assert keys == ["10/0-1"] and spent == 7_636 - 2_181
    # Against the one-way street the car has to go round the block, and the last edge is partial.
    keys, _ = drive(network, (10, 700), (10, 200))
    assert keys == ["10/0-1", "20/0-1", "30/0-1", "40/0-1", "10/0-1"]


def slow_search(network: graph.RoadNetwork, a: tuple[int, int], b: tuple[int, int]) -> int | None:
    """Dijkstra without a goal, arrays or shortcuts."""
    whole = network.segments.milliseconds.reshape(-1).tolist()
    allowed = network.segments.allowed.reshape(-1)
    best: dict[int, int] = {}
    found: list[int] = []
    heap: list[tuple[int, int]] = []

    def share(edge: int, at: int) -> int:
        return whole[edge] * (1000 - at if edge % 2 else at) // 1000

    for edge in (2 * a[0], 2 * a[0] + 1):
        if allowed[edge]:
            heapq.heappush(heap, (whole[edge] - share(edge, a[1]), edge))
            if a[0] == b[0] and share(edge, b[1]) > share(edge, a[1]):
                found.append(share(edge, b[1]) - share(edge, a[1]))
    while heap:
        spent, state = heapq.heappop(heap)
        if state in best:
            continue
        best[state] = spent
        for row in range(network.first[state], network.first[state + 1]):
            other = int(network.following[row])
            edge, time = int(network.edge[other]), spent + int(network.lost[row])
            if edge // 2 == b[0]:
                found.append(time + share(edge, b[1]))
            heapq.heappush(heap, (time + whole[edge], other))
    return min(found, default=None)


def random_network(seed: int) -> graph.RoadNetwork:
    """A town of 49 junctions with one-way streets, bans, signals, barriers and gaps."""
    random = np.random.default_rng(seed)
    places = {
        y * 7 + x + 1: (x * 90 + random.uniform(-20, 20), y * 90 + random.uniform(-20, 20))
        for x in range(7)
        for y in range(7)
    }
    ways, number = {}, 100
    for node in places:
        for other, inside in ((node + 1, node % 7 != 0), (node + 7, node + 7 <= 49)):
            if inside and random.random() > 0.08:
                tags = {"maxspeed": str(random.choice([30, 50, 80]))}
                if random.random() < 0.3:
                    tags["oneway"] = str(random.choice(["yes", "-1"]))
                ways[number] = ([node, other], tags)
                number += 1
    points = {int(node): {"highway": "traffic_signals"} for node in random.choice(49, 6, False) + 1}
    rules = []
    for _ in range(25):
        origin, via, target = (int(way) for way in random.choice(list(ways), 3))
        node = int(random.choice(ways[origin][0]))
        kind = str(random.choice(["no_left_turn", "only_straight_on", "no_right_turn"]))
        rules.append(rule(kind, origin, node if random.random() < 0.5 else [via], target))
    return roads(places, ways, points, rules)


@pytest.mark.parametrize("seed", range(4))
def test_the_search_agrees_with_a_simple_one(seed: int) -> None:
    network = random_network(seed)
    random = np.random.default_rng(seed + 50)
    count = len(network.segments)
    a, b = random.integers(0, count, (2, 150))
    a_at, b_at = random.integers(0, 1001, (2, 150))
    routes = search.search(network, Points(a, a_at), Points(b, b_at))
    spent = np.add.reduceat(
        np.r_[search.driving_ms(network, routes) + routes.lost, 0], routes.first[:-1]
    )
    reachable = 0
    for row in range(150):
        expected = slow_search(network, (a[row], a_at[row]), (b[row], b_at[row]))
        assert routes.found[row] == (expected is not None)
        if expected is not None:
            reachable += 1
            assert spent[row] == expected
    assert reachable > 60


@pytest.mark.parametrize("seed", range(3))
def test_a_way_around_a_jam_is_found_at_the_right_time(seed: int) -> None:
    """Every edge gets a wait that changes with the time of day. The slow search knows it too."""
    network = random_network(seed)
    random = np.random.default_rng(seed + 90)
    count = len(network.segments)
    bins = random.integers(0, 60, (count * 2, 288)).astype(np.int32) * 100
    delays = search.Delays(np.arange(count * 2, dtype=np.int32), bins, 300_000)
    a, b = random.integers(0, count, (2, 60))
    a_at, b_at = random.integers(0, 1001, (2, 60))
    departure = random.integers(0, 80_000_000, 60)
    routes = search.search(network, Points(a, a_at), Points(b, b_at), None, departure, delays)
    links = traffic.chain(np.arange(60), np.zeros(60, int), np.arange(60), departure)
    start, arrival, _ = traffic.times(network, routes, links, departure // 1000 * 1000, delays)
    quicker = search.search(network, Points(a, a_at), Points(b, b_at))
    free_start, blind, _ = traffic.times(network, quicker, links, start, delays)
    assert (free_start == start).all()
    found = routes.found
    assert found.sum() > 20 and (arrival[found] <= blind[found] + 1000).all()
    assert (arrival[found] < blind[found]).any()


def test_routes_can_be_picked_and_replaced() -> None:
    network = random_network(1)
    count = len(network.segments)
    a = Points(np.arange(20) % count, np.full(20, 300))
    b = Points((np.arange(20) * 7 + 5) % count, np.full(20, 600))
    all_, back = search.search(network, a, b), search.search(network, b, a)
    rows = np.array([3, 4, 11])
    mixed = all_.replaced(rows, back.take(rows))
    for row in range(20):
        source = back if row in rows else all_
        expected = source.edge[source.first[row] : source.first[row + 1]]
        assert mixed.edge[mixed.first[row] : mixed.first[row + 1]].tolist() == expected.tolist()
        assert mixed.begin[row] == source.begin[row] and mixed.end[row] == source.end[row]


# --- places -----------------------------------------------------------------------------------


def town(network: graph.RoadNetwork, houses: list[tuple[float, float]]) -> anchors.Anchors:
    centre = (2_658_000, 1_251_000)
    points = shapely.points([(centre[0] + x, centre[1] + y) for x, y in houses])
    area = shapely.box(centre[0] - 5000, centre[1] - 5000, centre[0] + 5000, centre[1] + 5000)
    return anchors.find(network, [area, None], points, A)


def test_places_lie_on_streets_among_buildings() -> None:
    network = block()
    # Three houses along the south side, one at the dead end, and one too far from every street.
    found = town(network, [(30, -10), (50, -20), (70, -10), (-50, 10), (50, -90)])
    assert found.counts["buildings_without_street"] == 1
    draws = found.draw(1, "roads/home", np.zeros(4000, int), np.arange(4000))
    south, end = segment(network, 10), segment(network, 50)
    assert set(draws.segment) == {south, end}
    assert (draws.segment == south).mean() == pytest.approx(0.75, abs=0.03)
    assert draws.share.min() >= 200 and draws.share.max() <= 800
    again = found.draw(1, "roads/home", np.zeros(4000, int), np.arange(4000))
    assert (draws.share == again.share).all()
    nowhere = found.draw(1, "roads/home", np.ones(3, int), np.arange(3))
    assert nowhere.segment.tolist() == [-1, -1, -1]


@pytest.mark.parametrize("tags", [{"highway": "primary"}, {"bridge": "yes"}, {"tunnel": "yes"}])
def test_nobody_starts_on_main_roads_or_bridges(tags: dict[str, str]) -> None:
    network = block(tags)
    found = town(network, [(50, -10), (110, 50)])
    draws = found.draw(1, "roads/home", np.zeros(200, int), np.arange(200))
    assert 10 in network.segments.way
    assert set(network.segments.way[draws.segment]) == {20, 50}


def test_nobody_starts_where_a_car_could_not_come_back() -> None:
    ways = {10: ([1, 2], {}), 20: ([2, 3], {}), 30: ([3, 4], {}), 40: ([4, 1], {})}
    network = roads(BLOCK | {8: (500, 500), 9: (600, 500)}, ways | {90: ([8, 9], {})})
    found = town(network, [(50, -10), (550, 510)])
    draws = found.draw(1, "roads/home", np.zeros(200, int), np.arange(200))
    assert set(network.segments.way[draws.segment]) == {10}
    assert found.counts["connected_share_built_up"] == 0.5


# --- who drives -------------------------------------------------------------------------------


def village() -> tuple[graph.RoadNetwork, anchors.Anchors]:
    """Two communes of one street block each, 3 km apart, with a road between them."""
    places = {n: xy for n, xy in BLOCK.items() if n < 5}
    far = {n + 10: (x + 3000, y) for n, (x, y) in places.items()}
    ring = [[1, 2], [2, 3], [3, 4], [4, 1]]
    ways: dict[int, tuple[list[int], dict[str, str]]] = {
        10 + i: (nodes, {}) for i, nodes in enumerate(ring)
    }
    ways |= {20 + i: ([n + 10 for n in nodes], {}) for i, nodes in enumerate(ring)}
    ways[99] = ([2, 11], {"highway": "primary", "maxspeed": "80"})
    network = roads(places | far, ways)
    east, north = 2_658_000, 1_251_000
    areas = [
        shapely.box(east + x - 200, north - 200, east + x + 300, north + 300) for x in (0, 3000)
    ]
    houses = shapely.points(
        [(east + x + dx, north + dy) for x in (0, 3000) for dx in (20, 50, 80) for dy in (-9, 109)]
    )
    return network, anchors.find(network, areas, houses, A)


COMMUTE = day((480, 12, 1, WORK), (1020, 12, 0, HOME))
ERRANDS = day((600, 12, 1, ERRAND), (660, 12, 0, HOME), (900, 12, 1, ERRAND), (990, 12, 0, HOME))


# Between the two communes, the only distance there is.
VILLAGE_KM = 3 * A.straight_line_detour


def survey_of(drives: float, cars: list[int]) -> survey.Survey:
    """Half of all drives for work and errands each, whoever makes them."""
    half = np.array([0, drives / 2, 0, drives / 2, 0])
    return survey.Survey(
        drives=drives,
        km=drives * VILLAGE_KM,
        by_purpose=half,
        km_by_purpose=half * VILLAGE_KM,
        by_age=np.ones(9),
        by_type=np.array([1.0, 1.0, 0.0]),
        by_region=np.r_[1.0, np.zeros(6)],
        commune_type=np.array([0, 1]),
        region=np.array([0, 0]),
        cars=np.array(cars),
    )


def choose(
    cars: list[int], drives: float = 0.8, loss: tuple[float, float] = (0, 0), count: int = 600
) -> tuple[drivers.Trips, drivers.Drives, Any]:
    network, places = village()
    residents, schedule = people([COMMUTE, ERRANDS] * count, [0, 1] * count)
    # The second commune does its errands at home, so that every tour starts in its own commune.
    schedule = replace(
        schedule, zone=np.where(schedule.activity == HOME, np.repeat([0, 1], [2, 4])[
            np.arange(len(schedule.zone)) % 6
        ], 1 - np.repeat([0, 1], [2, 4])[np.arange(len(schedule.zone)) % 6]),
    )  # fmt: skip
    order = np.argsort(residents.zone, kind="stable")
    residents = replace(
        residents,
        zone=residents.zone[order],
        household_zone=residents.household_zone[order],
        key=residents.key[order],
    )
    trips_of = np.diff(schedule.first)[order]
    row = np.concatenate([np.arange(schedule.first[p], schedule.first[p + 1]) for p in order])
    schedule = replace(
        schedule,
        first=np.r_[0, np.cumsum(trips_of)],
        **{
            name: getattr(schedule, name)[row]
            for name in ("departure", "minutes", "zone", "activity", "purpose")
        },
    )
    inside = np.array([True, True, False])
    middle = shapely.get_coordinates(
        shapely.line_interpolate_point(network.segments.lines, 0.5, normalized=True)
    )
    trips = drivers.trips(residents, schedule, inside, places, middle, 1)
    zones = SimpleNamespace(communes=2)
    targets = SimpleNamespace(school_age=np.ones(2), kindergarten_age=np.zeros(2))
    found = drivers.choose(
        trips, residents, zones, targets, survey_of(drives, cars), inside,  # type: ignore[arg-type]
        np.array([*loss, 0.0]), A, 1,
    )  # fmt: skip
    return trips, found, residents


@pytest.mark.parametrize("drives", [0.3, 0.8, 1.5])
def test_tours_are_driven_as_a_whole_and_as_often_as_the_survey_says(drives: float) -> None:
    trips, found, residents = choose([600, 600], drives)
    driven = np.zeros(len(trips.row), bool)
    driven[found.row] = True
    for tour in np.split(driven, np.flatnonzero(np.diff(trips.tour)) + 1):
        assert tour.all() or not tour.any()
    assert abs(len(found.row) / (drives * len(residents.zone)) - 1) < 0.05
    for _, _, have, want in found.fit:
        assert abs(have / want - 1) < 0.05


def test_trips_of_a_day_form_a_chain() -> None:
    trips, _, _ = choose([600, 600], count=20)
    same = trips.person[1:] == trips.person[:-1]
    for part in ("segment", "share"):
        begins, ends = getattr(trips.origin, part)[1:], getattr(trips.target, part)[:-1]
        assert (begins[same] == ends[same]).all()
    home = np.flatnonzero(trips.activity == HOME)
    first = np.searchsorted(trips.person, trips.person[home])
    assert (trips.target.segment[home] == trips.origin.segment[first]).all()


@pytest.mark.parametrize("cars", [[0, 600], [100, 250], [900, 600]])
def test_nobody_drives_a_car_that_is_not_registered(cars: list[int]) -> None:
    _, found, residents = choose(cars)
    owned = np.bincount(residents.household_zone, found.cars_of_household, 2)
    # Everybody lives alone, so no household has a second car.
    assert owned.tolist() == [min(number, 600) for number in cars]
    assert (found.car < found.cars_of_household[found.household]).all()


def test_jams_move_drives_elsewhere_but_not_their_number() -> None:
    trips, calm, _ = choose([600, 600], drives=0.3)
    _, jammed, _ = choose([600, 600], drives=0.3, loss=(0, 0))
    assert (calm.row == jammed.row).all()
    minutes = drivers.losses(
        trips, calm.row, np.full(len(calm.row), 600_000), np.zeros(3), A.longest_known_loss_min
    )
    assert (minutes[:2] > 5).all() and (minutes[:2] < 10).all() and minutes[2] == 0
    later = drivers.losses(
        trips, calm.row, np.zeros(len(calm.row)), minutes, A.longest_known_loss_min
    )
    assert later[:2] == pytest.approx(minutes[:2] / 2)


def test_one_car_serves_a_household_in_turn() -> None:
    given = drivers.reserve(
        np.array([0, 0, 0, 0, 1, 1]),
        np.array([400, 450, 500, 500, 450, 460]),
        np.array([500, 600, 700, 700, 900, 470]),
        np.array([True, True, True, True, True, False]),
        np.array([1, 2], np.int8),
    )
    # The second one finds no car. The third one leaves in the minute it comes back.
    assert given.tolist() == [0, -1, 0, -1, 0, -1]


# --- many cars on one road ----------------------------------------------------------------------


def line(count: int = 3) -> graph.RoadNetwork:
    """Streets of 100 m in a row, each a way of its own."""
    return roads(
        {n: (n * 100, 0) for n in range(count + 1)},
        {10 + n: ([n, n + 1], {}) for n in range(count)},
    )


def along(network: graph.RoadNetwork, cars: int, ways: list[int]) -> search.Routes:
    """The same way for everybody, from the start of the first road to the end of the last."""
    edges = np.array([segment(network, way) * 2 for way in ways], np.int32)
    zero = np.zeros(cars, np.int64)
    return search.Routes(
        np.arange(cars + 1) * len(ways),
        np.tile(edges, cars),
        np.zeros(cars * len(ways), np.int32),
        zero,
        zero + 1000,
    )


def drive_through(starts: list[int], per_hour: float, person: list[int] | None = None) -> Any:
    """Cars that reach the end of the first of three roads, which lets only some of them pass."""
    network = line()
    routes = along(network, len(starts), [10, 11, 12])
    planned = np.array(starts, np.int64)
    who = np.array(person if person else range(len(starts)))
    links = traffic.chain(who, np.zeros(len(starts), int), who, planned)
    whole = network.segments.milliseconds.reshape(-1)
    gate = np.full(len(whole), -1, np.int32)
    gate[segment(network, 10) * 2] = 0
    return traffic._simulate(
        planned, links.car_next, links.person_next, routes.first, routes.edge, routes.lost,
        routes.begin, routes.end, whole, np.array([3_600_000 / per_hour]), gate, 1,
        traffic.BIN_MS, traffic.BINS,
    )  # fmt: skip


def test_three_cars_at_one_outlet() -> None:
    """They reach it at seconds 10, 11 and 12. Every four seconds one can leave."""
    before = STREET_100_MS
    starts = [10_000 - before + 60_000, 11_000 - before + 60_000, 12_000 - before + 60_000]
    _, arrival, total, count, longest = drive_through(starts, 900)
    left = arrival - 2 * STREET_100_MS - 60_000
    assert left.tolist() == [10_000, 14_000, 18_000]
    assert total.sum() == 0 + 3000 + 6000 and count.sum() == 3 and longest == 6000
    _, free, total, _, _ = drive_through(starts, 1e9)
    assert (free - 2 * STREET_100_MS - 60_000).tolist() == [10_000, 11_000, 12_000]
    assert total.sum() == 0


def test_a_queue_drains() -> None:
    _, arrival, total, _, _ = drive_through([0, 0, 60_000], 900)
    assert np.diff(arrival).tolist() == [4000, 56_000]
    assert total.sum() == 4000


def test_a_car_that_is_late_leaves_late_again() -> None:
    """The second drive of the first person is planned before the first one is over."""
    start, arrival, _, _, _ = drive_through([0, 20_000], 900, person=[0, 0])
    assert start.tolist() == [0, 3 * STREET_100_MS]
    assert arrival[1] == 6 * STREET_100_MS


def test_published_times_follow_from_the_average_waits() -> None:
    network = line()
    routes = along(network, 2, [10, 11])
    edge = segment(network, 10) * 2
    row = np.full(6, -1, np.int32)
    row[edge] = 0
    bins = np.zeros((1, 288), np.int32)
    bins[0, 1:] = 6000
    delays = search.Delays(row, bins, 300_000)
    # Half way between the middles of the first two bins, the wait is half as long.
    planned = np.array([300_000 - STREET_100_MS + 500, 1500], np.int64)
    links = traffic.chain(np.array([0, 1]), np.zeros(2, int), np.array([0, 1]), planned)
    start, arrival, waited = traffic.times(network, routes, links, planned, delays)
    # Starts are whole seconds.
    assert (start % 1000 == 0).all() and (start >= planned).all()
    at = start[0] + STREET_100_MS
    assert waited[0] == 6000 * (at - 150_000) // 300_000
    assert waited[1] == 0
    assert (arrival - start - waited).tolist() == [2 * STREET_100_MS] * 2
    entries = traffic.entries(network, routes, start, delays)
    assert entries.sum() == 4 and entries[edge, 0] == 2


def test_capacity_by_lanes_kind_and_signal() -> None:
    tags = [{}, {"lanes": "2", "oneway": "yes"}, {"lanes:forward": "3", "lanes": "4"}]
    network = roads(
        {n: (n * 100, 0) for n in range(4)},
        {10 + n: ([n, n + 1], part) for n, part in enumerate(tags)},
        {1: {"highway": "traffic_signals"}},
    )
    limits = traffic.capacity(network, A).reshape(-1, 2)
    one, two, three = (segment(network, way) for way in (10, 11, 12))
    # Green for half of the time. The signal stops both roads that lead to it.
    assert limits[one].tolist() == [900, 600]
    assert limits[two, 0] == 1200
    assert limits[three].tolist() == [1800, 1200]


# --- proposals for later releases -------------------------------------------------------------


def test_a_proposal_explains_itself() -> None:
    network = block({"maxspeed": "unknown"})
    inside = np.ones(len(network.segments), dtype=bool)
    quiet = ~inside
    end, south = segment(network, 50), segment(network, 10)
    request = legs.Request(77, (end, 500), (south, 500), 1000)
    leg = legs.propose(network, request, quiet, inside)
    assert isinstance(leg, legs.CarLeg)
    assert leg.demand == 77 and leg.edges == (end * 2, south * 2)
    assert leg.distance_m == pytest.approx(100, abs=0.1)
    assert leg.arrival_ms > leg.departure_ms and leg.flags == ("limit_not_mapped",)
    assert "leaves_region" in legs.propose(network, request, quiet, quiet).flags  # type: ignore[union-attr]
    late = replace(request, latest_arrival_ms=1001)
    assert legs.propose(network, late, inside, inside) == ("edge_of_extract", "too_late")
    lost = replace(request, origin=(-1, 0))
    assert legs.propose(network, lost, quiet, inside) == ("no_anchor",)


# --- the extract and the finished files -------------------------------------------------------


def test_a_cut_extract_reads_like_its_source(tmp_path: Path) -> None:
    source = paths.FIXTURES / "osm.switzerland.osm.pbf"
    everywhere = (-180.0, -90.0, 180.0, 90.0)
    data = osm.read(source, everywhere)
    assert len(data.ways) > 1000 and data.restrictions and data.points
    osm.write(data, tmp_path / "cut.osm.pbf")
    assert osm.read(tmp_path / "cut.osm.pbf", everywhere) == data
    west = min(lon for lon, _ in data.position.values())
    assert osm.read(source, (west - 2, 0, west - 1, 90)).ways == []


def decode(network: dict[str, Any], cars: dict[str, Any]) -> list[list[int]]:
    """Every route of a file as directed edges, read as the documentation says."""
    first = np.r_[0, np.cumsum(network["turnCount"])]
    here = np.repeat(np.arange(len(network["turnCount"])), network["turnCount"])
    following = here + network["turnStep"]
    routes, at = [], 0
    for start in cars["firstEdge"].tolist():
        route = [start]
        while True:
            run, way = int(cars["turns"][at]), int(cars["turns"][at + 1])
            at += 2
            for _ in range(run):
                route.append(int(following[first[route[-1]]]))
            if way == export.END:
                break
            route.append(int(following[first[route[-1]] + way]))
        routes.append(route)
    assert at == len(cars["turns"])
    return routes


def check(folder: Path) -> RoadManifest:
    """Read the finished files without the code that wrote them."""
    full = folder / "full"
    manifest = RoadManifest.model_validate_json((full / build.MANIFEST).read_text("utf-8"))
    header, network = read(full / manifest.network_path)
    assert header["buildId"] == manifest.build_id
    assert len(network["segmentWay"]) == manifest.segments
    assert len(network["lineSteps"]) == manifest.segments_used
    whole = np.column_stack([network["timeForward"], network["timeBackward"]]).reshape(-1)
    seen: dict[tuple[int, int], int] = {}
    for hour in manifest.hours:
        head, cars = read(full / hour.cars)
        assert head["hour"] == hour.hour and len(cars["person"]) == hour.drives
        assert (np.diff(cars["person"]) >= 0).all()
        # The first of them is enough for a large file.
        sample = {name: values for name, values in cars.items()}
        if hour.drives > 2000:
            ends = np.flatnonzero(cars["turns"][1::2] == export.END)
            sample = {name: values[:2000] for name, values in cars.items()}
            sample["turns"] = cars["turns"][: 2 * (ends[1999] + 1)]
        for row, route in enumerate(decode(network, sample)):
            assert (whole[route] > 0).all()
            key = (int(cars["person"][row]), int(cars["trip"][row]))
            start = int(cars["startMinute"][row]) * 60 + int(cars["startSecond"][row])
            # A drive that touches two hours is the same in both.
            assert seen.setdefault(key, start) == start
        _, use = read(full / hour.use)
        assert (use["cars"] > 0).all() and use["edge"].max() < manifest.segments_used * 2
    assert manifest.drives == len(seen) or manifest.drives > 100_000

    people = manifest.people
    data = (full / people.path).read_bytes()
    assert people.offsets[-1] == len(data)
    assert people.first_person[-1] == manifest.residents or manifest.region != "switzerland"
    driven = 0
    for zone in range(min(40, len(people.offsets) - 1)):
        member = full / "../../member.bin"
        member.write_bytes(data[people.offsets[zone] : people.offsets[zone + 1]])
        head, table = read(member)
        member.unlink()
        assert head["zone"] == zone and head["buildId"] == manifest.population_build_id
        assert len(table["personAge"]) == np.diff(people.first_person)[zone]
        driven += int(table["tripDriven"].sum())
    assert driven <= manifest.drives
    assert len(manifest.course) == 1440
    for point in manifest.checkpoints:
        assert point.driving == manifest.course[point.minute]
        assert point.waiting <= point.driving and point.driving_free <= point.driving
    return manifest


def test_drives_of_the_extract(built: Built) -> None:
    manifest = check(built[0])
    assert manifest.area == ["municipality:3001"]
    assert manifest.drives > 5000 and manifest.cars_driven <= manifest.cars


@pytest.mark.skipif(
    not (paths.WEB_DATA / "full").exists(), reason="the cars of the country are not built here"
)
def test_the_whole_country() -> None:
    manifest = check(paths.WEB_DATA)
    assert manifest.area == ["country:CH"] and manifest.communes == 2110
    assert manifest.residents > 8_800_000 and manifest.drives > 9_000_000
    assert manifest.network.connected_share_built_up >= 0.95
    assert manifest.comparison.stations > 180


def test_every_number_is_explained() -> None:
    assert set(Assumptions.__dataclass_fields__) == set(config.NOTES)
