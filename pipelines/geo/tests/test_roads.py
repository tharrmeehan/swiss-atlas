"""Cars: what they may use, how roads connect, which way is quickest, who drives, and the files."""

import heapq
from collections.abc import Mapping
from dataclasses import replace
from itertools import pairwise
from pathlib import Path
from typing import Any

import numpy as np
import pyogrio
import pytest
import shapely
from pyproj import Transformer
from test_transit import read
from test_walking import ERRAND, HOME, WORK, day, people

from atlas_geo import paths
from atlas_geo.adapters import osm
from atlas_geo.adapters.osm import Restriction, RoadData, Way
from atlas_geo.contracts import Catalog, RoadManifest
from atlas_geo.roads import anchors, build, config, graph, legs, profile, queue, search, tours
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


def test_routes_are_kept_until_something_they_depend_on_changes(tmp_path: Path) -> None:
    network = block()
    a = Points(np.array([0, 0, 1]), np.array([300, 300, 600]))
    b = Points(np.array([1, 1, 0]), np.array([600, 600, 300]))
    first, counts = search.cached(network, a, b, tmp_path, "free")
    # The way back is a request of its own.
    assert counts == {"requests": 3, "distinct_pairs": 2, "from_cache": 0, "searched": 2}
    again, counts = search.cached(network, a, b, tmp_path, "free")
    assert counts["from_cache"] == 2
    for name in ("first", "edge", "lost", "begin", "end"):
        assert (getattr(first, name) == getattr(again, name)).all()
    moved = Points(b.segment, b.share + 1)
    assert search.cached(network, a, moved, tmp_path, "free")[1]["from_cache"] == 0
    assert search.cached(network, a, b, tmp_path, "rush hour")[1]["from_cache"] == 0
    for other in (
        block({"maxspeed": "30"}),
        block({"oneway": "yes"}),
        block(rules=[rule("no_left_turn", 50, 1, 40)]),
        block(points={1: {"highway": "traffic_signals"}}),
    ):
        assert search.cached(other, a, b, tmp_path, "free")[1]["from_cache"] == 0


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


def village(joined: bool = True) -> tuple[graph.RoadNetwork, anchors.Anchors]:
    """Two communes of one street block each, 3 km apart, with or without a road between them."""
    places = {n: xy for n, xy in BLOCK.items() if n < 5}
    far = {n + 10: (x + 3000, y) for n, (x, y) in places.items()}
    ring = [[1, 2], [2, 3], [3, 4], [4, 1]]
    ways = {10 + i: (nodes, {}) for i, nodes in enumerate(ring)}
    ways |= {20 + i: ([n + 10 for n in nodes], {}) for i, nodes in enumerate(ring)}
    if joined:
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


def assign(
    days: list[Any],
    homes: list[int] | None = None,
    household: list[int] | None = None,
    walked: list[int] | None = None,
    age: int = 3,
    folder: Path | None = None,
    roads_and_places: tuple[graph.RoadNetwork, anchors.Anchors] | None = None,
    edge: tuple[int, ...] = (),
    **changes: float,
) -> tours.Plan:
    network, places = roads_and_places or village()
    residents, schedule = people(days, homes or [0] * len(days))
    if household:
        sizes = np.bincount(household)
        residents = replace(
            residents,
            household=np.array(household),
            household_size=sizes,
            household_first=np.r_[0, np.cumsum(sizes)],
        )
    residents = replace(residents, age=np.full(len(days), age))
    inside = np.array([True, True, False])
    assumptions = replace(A, **({"tour_share": 1.0} | changes))
    assert folder is not None
    return tours.plan(
        tours.demand(residents, schedule, inside),
        residents,
        inside,
        np.array(walked or [], dtype=int),
        places,
        network,
        np.isin(network.segments.way, edge),
        folder,
        "free",
        assumptions,
        1,
    )


COMMUTE = day((480, 12, 1, WORK), (1020, 12, 0, HOME))


def names(plan: tours.Plan) -> list[str]:
    return [config.STATUSES[code] for code in plan.status]


def test_a_tour_is_driven_there_and_back(tmp_path: Path) -> None:
    plan = assign([COMMUTE], folder=tmp_path)
    assert names(plan) == ["driving", "driving"]
    assert plan.departure.tolist() == [480 * 60_000, 1020 * 60_000]
    assert (plan.arrival < plan.planned_arrival).all(), "whoever is early waits at the destination"
    routes = plan.routes
    first, last = routes.edge[routes.first[:-1]], routes.edge[routes.first[1:] - 1]
    assert (first[1] >> 1, last[1] >> 1) == (last[0] >> 1, first[0] >> 1)
    assert plan.car.tolist() == [0, 0]


@pytest.mark.parametrize(
    ("days", "options", "reasons"),
    [
        ([COMMUTE], {"age": 1}, ["not_eligible"] * 2),
        ([COMMUTE], {"tour_share": 0.0}, ["not_selected"] * 2),
        ([COMMUTE], {"least_distance_m": 9000.0}, ["too_near"] * 2),
        # Twelve minutes one way, but one minute back. The drive is not squeezed into it.
        ([day((480, 12, 1, WORK), (1020, 1, 0, HOME))], {}, ["too_late"] * 2),
        # The second zone of three is a place the source does not name.
        ([day((480, 30, 2, WORK), (1020, 30, 0, HOME))], {}, ["leaves_area"] * 2),
        # A walk in the evening keeps the whole resident on foot.
        (
            [day(*COMMUTE, (1100, 9, 0, ERRAND), (1200, 9, 0, HOME))],
            {"walked": [2, 3]},
            ["walks_today", "walks_today", "on_foot", "on_foot"],
        ),
        # Work by car, then a tour abroad. Only the first one is known.
        (
            [day(*COMMUTE, (1100, 30, 2, ERRAND), (1200, 30, 0, HOME))],
            {},
            ["driving", "driving", "leaves_area", "leaves_area"],
        ),
        ([day()], {}, []),
    ],
)
def test_outcomes(
    days: list[Any], options: dict[str, Any], reasons: list[str], tmp_path: Path
) -> None:
    plan = assign(days, folder=tmp_path, **options)
    assert names(plan) == reasons
    assert len(plan.row) == reasons.count("driving")


def test_files_of_two_different_plans_never_share_an_id(tmp_path: Path) -> None:
    network = village()[0]
    ids = {
        build._build_id(config.HERISAU, network, A, "1234", assign([COMMUTE] * 2, **options))
        for options in (
            {"folder": tmp_path},
            {"folder": tmp_path, "walked": [0]},
            {"folder": tmp_path, "homes": [0, 1]},
        )
    }
    assert len(ids) == 3


def test_a_drive_keeps_a_minute_to_spare(tmp_path: Path) -> None:
    drive_ms = int(assign([COMMUTE], folder=tmp_path).arrival[0]) - 480 * 60_000
    minutes = drive_ms // 60_000 + 1
    for planned, status in ((minutes, "too_late"), (minutes + 1, "driving")):
        plan = assign([day((480, planned, 1, WORK), (1020, 12, 0, HOME))], folder=tmp_path)
        assert names(plan) == [status] * 2


def test_a_drive_without_a_usable_route_is_refused(tmp_path: Path) -> None:
    # The way between the villages comes too close to where the extract ends.
    assert names(assign([COMMUTE], folder=tmp_path, edge=(99,))) == ["edge_of_extract"] * 2
    # Without that way nobody can start in one of the two, because it leads nowhere.
    apart, joined = village(joined=False), village()
    assert names(assign([COMMUTE], folder=tmp_path, roads_and_places=apart)) == ["no_anchor"] * 2
    # And with places all the same, there is no route between them.
    cut = (apart[0], joined[1])
    assert names(assign([COMMUTE], folder=tmp_path, roads_and_places=cut)) == ["unreachable"] * 2


def test_one_car_serves_a_household_in_turn(tmp_path: Path) -> None:
    """Two members overlap. A third one leaves in the minute the car comes back."""
    overlapping = day((500, 12, 1, ERRAND), (600, 12, 0, HOME))
    evening = day((1032, 12, 1, ERRAND), (1100, 12, 0, HOME))
    plan = assign([overlapping, COMMUTE, evening], household=[0, 0, 0], folder=tmp_path)
    assert names(plan) == ["car_in_use"] * 2 + ["driving"] * 4
    assert set(plan.car) == {0} and plan.household.tolist() == [0]
    # The same people in households of their own all drive, each in a car of their own.
    apart = assign([overlapping, COMMUTE, evening], folder=tmp_path)
    assert names(apart) == ["driving"] * 6 and len(apart.household) == 3
    two = assign([overlapping, COMMUTE], household=[0, 0], folder=tmp_path, cars_per_household=2)
    assert names(two) == ["driving"] * 4 and len(two.household) == 2


def test_reservations_of_other_households_do_not_matter() -> None:
    given = tours.reserve(
        np.array([4, 4, 4, 7]), np.array([10, 20, 30, 15]), np.array([30, 40, 50, 60]), 1
    )
    assert given.tolist() == [0, -1, 0, 0]


# --- waiting at a bottleneck ------------------------------------------------------------------


def outlet(
    ready: list[int], capacity: float = 900, constrained: Any = (7,), edges: Any = None
) -> queue.Run:
    """Cars that reach the end of edge 7 at the given seconds, then drive on for five seconds."""
    count = len(ready)
    edge = np.array(edges if edges is not None else [[7, 8]] * count).reshape(-1)
    duration = np.array([[second, 5] for second in ready]).reshape(-1) * 1000
    return queue.simulate(
        np.arange(count + 1) * 2, edge, duration, np.zeros(count, int), np.arange(count),
        np.array(constrained), capacity,
    )  # fmt: skip


def test_three_cars_at_one_outlet() -> None:
    """900 cars per hour are one every four seconds."""
    run = outlet([10, 11, 12])
    assert ((run.ready + run.delay) // 1000).tolist() == [10, 14, 18]
    assert (run.delay // 1000).tolist() == [0, 3, 6]
    assert run.delay.mean() == 3000
    at = 13_000
    assert ((run.ready <= at) & (at < run.ready + run.delay)).sum() == 2
    assert queue.most_waiting(run) == 2
    assert (run.arrival // 1000).tolist() == [15, 19, 23]
    free = outlet([10, 11, 12], constrained=())
    assert (free.arrival // 1000).tolist() == [15, 16, 17] and not len(free.delay)


def test_a_queue_drains_and_equal_arrivals_keep_their_order() -> None:
    assert (outlet([10, 11, 40]).delay // 1000).tolist() == [0, 3, 0]
    assert (outlet([10, 10, 10]).delay // 1000).tolist() == [0, 4, 8]
    # First come, first served, not first numbered.
    assert (outlet([12, 10, 11]).delay // 1000).tolist() == [6, 0, 3]


def test_opposite_directions_and_other_roads_do_not_share_a_queue() -> None:
    both = outlet([10, 10], edges=[[14, 8], [15, 8]], constrained=(14, 15))
    assert not both.delay.any()


def test_who_ends_on_the_road_never_reaches_its_outlet() -> None:
    run = queue.simulate(
        np.array([0, 1, 3]), np.array([7, 7, 8]), np.array([5000, 9000, 1000]),
        np.zeros(2, int), np.arange(2), np.array([7]), 900,
    )  # fmt: skip
    assert run.journey.tolist() == [1] and run.arrival.tolist() == [5000, 10000]


def test_delay_reaches_the_next_outlet_and_the_next_tour() -> None:
    """Car 0 is held up at edge 7, reaches 9 behind car 2, and leaves late for its next drive."""
    first = np.array([0, 3, 6, 8, 9])
    edge = np.array([7, 9, 1, 7, 2, 2, 9, 1, 3])
    duration = np.array([10, 5, 1, 9, 1, 1, 16, 1, 30]) * 1000
    departure = np.array([0, 0, 0, 17]) * 1000
    run = queue.simulate(first, edge, duration, departure, np.array([0, 1, 2, 0]), [7, 9], 900)
    waits = {(int(j), int(o)): int(d) // 1000 for j, o, d in zip(
        run.journey, run.ordinal, run.delay, strict=True)}  # fmt: skip
    # Without the limit car 0 would be at the second outlet at 15, before car 2 at 16.
    assert waits == {(0, 0): 3, (0, 1): 2, (1, 0): 0, (2, 0): 0}
    assert run.departure.tolist() == [0, 0, 0, 21_000]
    assert run.arrival[3] == 51_000


@pytest.mark.parametrize("capacity", [0, -5, float("nan")])
def test_a_capacity_has_to_let_somebody_pass(capacity: float) -> None:
    with pytest.raises(ValueError, match="nobody"):
        outlet([1], capacity)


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


def check(folder: Path) -> RoadManifest:
    """Reads the files again without the code that wrote them, and drives the whole day."""
    manifest = RoadManifest.model_validate_json((folder / "roads.json").read_text("utf-8"))
    header, table = read(folder / "roads.bin")
    people_header, population = read(folder / "population.bin")
    assert header["buildId"] == manifest.build_id
    assert manifest.population_build_id == people_header["buildId"] == header["populationBuildId"]

    # Every trip of the region has one outcome, and those on foot are the published walks.
    owner = np.repeat(np.arange(len(population["personTrips"])), population["personTrips"])
    household = np.repeat(np.arange(len(population["householdSize"])), population["householdSize"])
    counts = np.bincount(table["tripStatus"], minlength=len(manifest.statuses))
    assert counts.tolist() == manifest.by_status and counts.sum() == manifest.trips
    assert (np.diff(table["tripRow"]) > 0).all()
    for walks_file in folder.glob("walks-*.bin"):
        _, walks = read(walks_file)
        on_foot = walks["tripRow"][walks["tripStatus"] == 0]
        here = np.isin(table["tripRow"], on_foot)
        assert (table["tripStatus"][here] == manifest.statuses.index("on_foot")).all()

    trip = table["tripRow"][table["tripStatus"] == 0]
    departure = population["tripDeparture"][trip].astype(np.int64) * 60_000
    planned = departure + population["tripMinutes"][trip].astype(np.int64) * 60_000
    arrival = departure + table["journeyTime"]
    assert (arrival <= planned).all()
    assert (table["carHousehold"][table["journeyCar"]] == household[owner[trip]]).all()

    # Put the parts of the day together. A journey in two of them has to be the same in both.
    routes: dict[int, tuple[Any, ...]] = {}
    repeated = 0
    for shard in manifest.shards:
        info, part = read(folder / shard.path)
        assert info["buildId"] == manifest.build_id
        assert len(part["journey"]) == shard.journeys
        low, high = shard.start_minute * 60_000, shard.end_minute * 60_000
        first = np.r_[0, np.cumsum(part["routeEdges"].astype(int))]
        for row, journey in enumerate(part["journey"].tolist()):
            rows = slice(first[row], first[row + 1])
            route = (
                part["edge"][rows].tolist(),
                part["edgeLost"][rows].tolist(),
                int(part["routeBegin"][row]),
                int(part["routeEnd"][row]),
            )
            repeated += journey in routes
            assert routes.setdefault(journey, route) == route
        running = np.flatnonzero((departure < high) & (arrival > low))
        assert set(running) <= set(part["journey"].tolist())
    assert sorted(routes) == list(range(manifest.journeys))
    if manifest.region == "aargau":
        assert repeated > 50, "journeys cross the edges of the files"

    time = np.column_stack([table["timeForward"], table["timeBackward"]]).reshape(-1)
    length = np.repeat(table["segmentDecimetres"], 2) / 10
    steps = np.r_[0, np.cumsum(table["lineSteps"].astype(int))]
    inner = np.cumsum(np.column_stack([table["stepLon"], table["stepLat"]]), axis=0)
    inner = np.vstack([[0, 0], inner])
    start = np.column_stack([table["lineLon"], table["lineLat"]])
    end = start + inner[steps[1:]] - inner[steps[:-1]]
    assert len(start) == manifest.segments_used

    waits = {
        (int(j), int(o)): int(d)
        for j, o, d in zip(
            table.get("waitJourney", []),
            table.get("waitOrdinal", []),
            table.get("waitTime", []),
            strict=True,
        )
    }
    entered, moved, drove = [], [], []
    limited = arrival.copy()
    for journey, (edges, lost, begin, stop) in routes.items():
        clock, travelled = int(departure[journey]), 0.0
        for ordinal, edge in enumerate(edges):
            a = begin if ordinal == 0 else 0
            b = stop if ordinal == len(edges) - 1 else 1000
            assert time[edge] > 0, "against a one-way street"
            moving = int(time[edge]) * b // 1000 - int(time[edge]) * a // 1000
            entered.append(clock)
            moved.append(moving)
            drove.append(length[edge] * (b - a) / 1000)
            travelled += drove[-1]
            clock += moving + lost[ordinal]
            limited[journey] += waits.get((journey, ordinal), 0)
        assert clock == arrival[journey], "driving and waiting add up to the journey"
        assert travelled == pytest.approx(table["journeyDecimetres"][journey] / 10, abs=6)
        ends = [(end[e // 2], start[e // 2]) if e % 2 else (start[e // 2], end[e // 2])
                for e in edges]  # fmt: skip
        for before, after in pairwise(ends):
            assert (before[1] == after[0]).all(), "a car leaps"
    assert manifest.traversals == len(entered)

    # Every car stays with its household, never overlaps, and starts where it was left.
    order = np.lexsort((departure, table["journeyCar"]))

    def place(journey: int, last: bool) -> tuple[int, int]:
        edges, _, begin, stop = routes[journey]
        edge, at = (edges[-1], stop) if last else (edges[0], begin)
        return edge // 2, 1000 - at if edge % 2 else at

    home = None
    for before, after in pairwise([*order.tolist(), None]):
        home = place(before, False) if home is None else home
        same = after is not None and table["journeyCar"][before] == table["journeyCar"][after]
        if same:
            assert planned[before] <= departure[after]
            assert place(before, True) == place(after, False)
        else:
            assert place(before, True) == home, "a car does not end the day at home"
            home = None

    # Counted minute by minute from the plain lists.
    into, driving_ms, metres = np.array(entered), np.array(moved), np.array(drove)
    for point in manifest.checkpoints:
        now = point.minute * 60_000
        assert ((departure <= now) & (now < arrival)).sum() == point.driving
        assert ((arrival <= now) & (now < planned)).sum() == point.early
        window = manifest.window_minutes * 60_000
        assert ((into > now - window) & (into <= now)).sum() == point.entries
        share = np.clip((now - into) / np.maximum(driving_ms, 1), 0, 1)
        # Lengths are published in whole decimetres.
        driven = (metres * share).sum() / 1000
        assert driven == pytest.approx(point.vehicle_km, rel=1e-5, abs=0.02)

    # The second run holds the same cars, and nobody is late because of it.
    if (comparison := manifest.comparison) is not None:
        extra = limited - arrival
        assert (limited <= planned).all() and comparison.late == 0
        assert (extra > 0).sum() == comparison.journeys_waiting
        assert extra.sum() / 1000 == pytest.approx(comparison.total_wait_s, abs=0.1)
        for journey, ordinal in waits:
            assert routes[journey][0][ordinal] in comparison.outlets
    else:
        assert not waits
    layer = pyogrio.read_dataframe(folder / "roads.pmtiles", ZOOM_LEVEL=13, fid_as_index=True)
    assert set(layer["kind"]) <= set(manifest.kinds)
    return manifest


def test_drives_of_the_extract(built: Built) -> None:
    manifest = check(built[0])
    assert manifest.area == ["municipality:3001"]
    assert manifest.journeys > 50
    assert manifest.comparison is not None and manifest.comparison.journeys_waiting > 0


def test_published_drives() -> None:
    manifest = check(paths.WEB_DATA)
    assert manifest.area == ["canton:19"] and manifest.communes == 196
    assert manifest.journeys > 5000
    assert manifest.network.connected_share_built_up >= 0.95
    assert manifest.network.turn_rules["over_a_connecting_way"] > 50
    lost = sum(manifest.by_status[manifest.statuses.index(name)] for name in manifest.unresolved)
    assert lost / (lost + manifest.journeys) < 0.10


def test_the_same_seed_gives_the_same_cars(tmp_path: Path) -> None:
    one, two = (
        assign([COMMUTE] * 9, folder=tmp_path / "a"),
        assign([COMMUTE] * 9, folder=tmp_path / "b"),
    )
    assert (one.routes.edge == two.routes.edge).all() and (one.arrival == two.arrival).all()


def test_every_number_is_explained_and_every_status_named() -> None:
    assert set(Assumptions.__dataclass_fields__) == set(config.NOTES)
    assert [config.STATUSES[code] for code in config.UNRESOLVED] == [
        "no_anchor", "unreachable", "edge_of_extract", "too_late",
    ]  # fmt: skip
