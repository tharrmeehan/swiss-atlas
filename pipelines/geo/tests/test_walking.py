"""Walks: what may be walked, how lines connect, which way is taken, and the finished files."""

import heapq
from dataclasses import replace
from itertools import pairwise
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import pandas as pd
import pytest
import shapely
from test_streets import frame
from test_transit import read

from atlas_geo import paths
from atlas_geo.contracts import Catalog, WalkManifest
from atlas_geo.population import config as population
from atlas_geo.population.activities import Schedule
from atlas_geo.population.households import Population
from atlas_geo.transit.network import between_nodes, from_geometry
from atlas_geo.walking import config, graph, journeys, places, profile
from atlas_geo.walking.config import NO_PLACE, TOO_FAR, TOO_NEAR, WALKED, Assumptions

Built = tuple[Path, Catalog]
A = Assumptions()


def lifted(source: gpd.GeoDataFrame, height: float = 0.0) -> gpd.GeoDataFrame:
    return source.set_geometry(shapely.force_3d(source.geometry.values, height))


def network(*rows: dict[str, Any]) -> graph.WalkNetwork:
    return graph.build(lifted(frame(*rows)), A)


def node(walk: graph.WalkNetwork, x: float, y: float) -> int:
    distance = shapely.distance(walk.network.nodes, shapely.Point(x, y))
    assert distance.min() < 0.01
    return int(np.argmin(distance))


def way(walk: graph.WalkNetwork, start: tuple[float, float], end: tuple[float, float]) -> float:
    pair = np.array([node(walk, *start)]), np.array([node(walk, *end)])
    found = graph.ways(walk, *pair, np.array([1e6]), A)
    graph.directions(walk, found)
    return float(found.distance[0])


# --- what may be walked -----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("street", "reason"),
    [
        ({}, ""),
        ({"kind": "path", "surface": "natural"}, ""),
        ({"restriction": "general"}, ""),
        ({"restriction": "no vehicles"}, ""),
        ({"structure": "bridge"}, ""),
        ({"structure": "stairs", "kind": "path"}, ""),
        ({"structure": "tunnel", "kind": "path"}, ""),
        ({"kind": "connector", "restriction": None}, ""),
        ({"kind": "path", "hiking": "hiking"}, ""),
        # Signposts of a mountain route also hang along ordinary streets.
        ({"hiking": "mountain"}, ""),
        ({"kind": "motorway"}, "motorway network"),
        ({"kind": "ramp"}, "motorway network"),
        ({"kind": "wide", "importance": "motorway"}, "motorway network"),
        ({"kind": "via_ferrata"}, "not a street or path"),
        ({"kind": "unmarked"}, "not a street or path"),
        ({"restriction": None}, "access not recorded"),
        ({"restriction": "military"}, "access restricted"),
        ({"restriction": "closed"}, "access restricted"),
        ({"restriction": "cycle path"}, "access restricted"),
        ({"structure": "tunnel"}, "road tunnel"),
        ({"structure": "ford", "kind": "path"}, "ford"),
        ({"kind": "path", "hiking": "alpine"}, "mountain trail"),
        ({"kind": "track", "hiking": "mountain"}, "mountain trail"),
    ],
)
def test_access(street: dict[str, Any], reason: str) -> None:
    assert profile.refusal(frame({"line": [(0, 0), (1, 0)]} | street)).tolist() == [reason]


def test_a_kind_without_a_rule_is_an_error() -> None:
    with pytest.raises(KeyError, match="escalator"):
        profile.refusal(frame({"line": [(0, 0), (1, 0)], "kind": "escalator"}))


# --- how lines connect --------------------------------------------------------------------------


def test_lines_that_cross_without_a_common_end_stay_apart() -> None:
    """A path under a bridge. Taking the crossing for a junction would save 160 m."""
    walk = network(
        {"line": [(0, 0), (100, 0)], "structure": "bridge"},
        {"line": [(50, -50), (50, 50)], "kind": "path"},
        {"line": [(100, 0), (100, -50)]},
        {"line": [(100, -50), (50, -50)]},
    )
    assert way(walk, (0, 0), (50, 50)) == pytest.approx(300)


def test_loose_ends_are_not_joined_however_close() -> None:
    walk = network(
        {"line": [(0, 0), (100, 0)]},
        {"line": [(100.3, 0), (200, 0)]},
        {"line": [(0, 0), (0, 50)]},
    )
    assert walk.counts["parts"] == 2
    assert way(walk, (0, 0), (200, 0)) == np.inf
    assert not walk.connected[node(walk, 200, 0)]
    assert walk.connected[node(walk, 0, 50)]


def test_a_barrier_is_walked_around_and_a_dead_end_is_left_again() -> None:
    around = [(100.0, 0.0), (100.0, 300.0), (200.0, 300.0), (200.0, 0.0)]
    walk = network(
        {"line": [(0, 0), (100, 0)]},
        {"line": [(100, 0), (200, 0)], "restriction": "closed"},
        {"line": around},
        {"line": [(100, 0), (100, -80)]},
    )
    assert way(walk, (0, 0), (200, 0)) == pytest.approx(800)
    assert way(walk, (100, -80), (0, 0)) == pytest.approx(180)


def test_ends_at_different_heights_are_noticed() -> None:
    low = lifted(frame({"line": [(0, 0), (100, 0)]}), 400.0)
    high = lifted(frame({"line": [(100, 0), (200, 0)], "uuid": "f" * 32}), 406.0)
    both = gpd.GeoDataFrame(pd.concat([low, high], ignore_index=True), crs=low.crs)
    assert graph.build(both, A).counts["largest_height_gap_m"] == 6


# --- which way is taken ---------------------------------------------------------------------------


def test_quiet_streets_win_until_they_are_too_long() -> None:
    def detour(depth: float) -> float:
        walk = network(
            {"line": [(0, 0), (100, 0)], "kind": "wide"},
            {"line": [(0, 0), (0, depth), (100, depth), (100, 0)], "kind": "path"},
        )
        return way(walk, (0, 0), (100, 0))

    assert detour(10) == 120, "the distance is the real one, not the cost"
    assert detour(20) == 100


def solve(lines: Any, weight: Any, start: tuple[int, int], end: tuple[int, int]) -> float:
    """A second solver on coordinates, without anything from the pipeline."""
    links: dict[Any, list[tuple[Any, float]]] = {}
    for line, factor in zip(lines, weight, strict=True):
        a, b = line.coords[0], line.coords[-1]
        links.setdefault(a, []).append((b, line.length * factor))
        links.setdefault(b, []).append((a, line.length * factor))
    best = {start: 0.0}
    heap = [(0.0, start)]
    while heap:
        cost, place = heapq.heappop(heap)
        if place == end:
            return cost
        if cost > best[place]:
            continue
        for other, step in links.get(place, []):
            if cost + step < best.get(other, np.inf):
                best[other] = cost + step
                heapq.heappush(heap, (cost + step, other))
    return np.inf


def test_ways_agree_with_a_second_solver() -> None:
    random = np.random.default_rng(5)
    lines, weight = [], []
    for x in range(12):
        for y in range(12):
            for dx, dy in ((1, 0), (0, 1), (1, 1)):
                if random.random() < 0.6:
                    bend = (x + dx / 2 + random.random() / 3, y + dy / 2)
                    points = [(x, y), bend, (x + dx, y + dy)]
                    lines.append(shapely.LineString([(a * 100.0, b * 100.0) for a, b in points]))
                    weight.append(random.choice([1.0, 1.3]))
    net = from_geometry(np.array(lines, dtype=object), np.array(weight))
    pairs = random.integers(0, len(net.nodes), (200, 2))
    found = between_nodes(net, pairs[:, 0], pairs[:, 1], np.full(200, np.inf))
    rows = np.repeat(np.arange(200), np.diff(found.first))
    cost = np.bincount(rows, (net.length * net.weight)[found.lines], 200)
    points = [(point.x, point.y) for point in net.nodes]
    expected = [solve(lines, weight, points[a], points[b]) for a, b in pairs]
    assert np.isinf(expected).any(), "some pairs lie in separate parts"
    assert np.where(found.found, cost, np.inf) == pytest.approx(expected)

    # The limit is a cost: whatever lies beyond it is not found, and nothing else is lost.
    limited = between_nodes(net, pairs[:, 0], pairs[:, 1], np.full(200, 500.0))
    assert (limited.found == (np.array(expected) <= 500)).all()


def test_a_leap_between_lines_is_an_error() -> None:
    walk = network(
        {"line": [(0, 0), (9, 0)]}, {"line": [(9, 0), (20, 0)]}, {"line": [(20, 0), (40, 0)]}
    )
    ends = np.array([node(walk, 0, 0)]), np.array([node(walk, 40, 0)])
    found = graph.ways(walk, *ends, np.array([100.0]), A)
    broken = replace(found, paths=replace(found.paths, lines=found.paths.lines[[0, 2, 2]]))
    with pytest.raises(ValueError, match="leaps"):
        graph.directions(walk, broken)


# --- places and days ------------------------------------------------------------------------------


def grid(size: int = 12, step: float = 100.0) -> graph.WalkNetwork:
    rows: list[dict[str, Any]] = []
    for a in range(size):
        for b in range(size - 1):
            rows.append({"line": [(b * step, a * step), ((b + 1) * step, a * step)]})
            rows.append({"line": [(a * step, b * step), (a * step, (b + 1) * step)]})
    # An island, among as many houses as everything else.
    rows.append({"line": [(1050, 1050), (1060, 1050)]})
    return network(*rows)


def town(walk: graph.WalkNetwork, schools: list[tuple[bool, bool]] | None = None) -> places.Places:
    """Everything west of x = 1070 is commune and settlement; the first row is a cemetery."""
    houses = shapely.points([(x * 25.0, y * 25.0) for x in range(44) for y in range(44)])
    levels = schools if schools is not None else [(True, False), (False, True)]
    grounds = [shapely.box(300 + i * 300, 310, 340 + i * 300, 350) for i in range(len(levels))]
    return places.find(
        walk,
        shapely.box(-10, -10, 1070, 1200),
        np.array([shapely.box(-10, -10, 2000, 2000)], dtype=object),
        np.array([shapely.box(-10, -10, 2000, 10)], dtype=object),
        houses,
        gpd.GeoDataFrame(
            {
                "compulsory": np.array([first for first, _ in levels], dtype=bool),
                "later": np.array([later for _, later in levels], dtype=bool),
            },
            geometry=grounds,
            crs="EPSG:2056",
        ),
        A,
    )


def test_places_are_connected_junctions_among_buildings() -> None:
    walk = grid()
    found = town(walk)
    chosen = walk.network.nodes[found.built_up.node]
    x, y = shapely.get_x(chosen), shapely.get_y(chosen)
    assert found.counts["not_connected"] == 2
    assert walk.connected[found.built_up.node].all()
    assert x.max() <= 1000 and y.min() >= 100
    draws = found.built_up.draw(1, "walk/home", np.arange(500))
    assert set(draws) <= set(found.built_up.node) and len(set(draws)) > 50
    assert (draws == found.built_up.draw(1, "walk/home", np.arange(500))).all()
    assert (draws != found.built_up.draw(2, "walk/home", np.arange(500))).any()
    school = walk.network.nodes[found.compulsory_school.draw(1, "s", np.arange(9))]
    assert {(point.x, point.y) for point in school} == {(300.0, 300.0)}


def test_without_a_suitable_ground_there_is_no_place() -> None:
    found = town(grid(), schools=[(True, False)])
    assert found.later_school.draw(1, "walk/school", np.arange(3)).tolist() == [-1, -1, -1]


HOME, WORK, EDUCATION, ERRAND = 0, 1, 2, 3


def day(*trips: tuple[int, int, int, int]) -> list[tuple[int, int, int, int]]:
    """(departure, minutes, zone, activity)"""
    return list(trips)


def people(days: list[list[tuple[int, int, int, int]]], homes: list[int]) -> tuple[Any, Any]:
    count = len(days)
    table = np.array([trip for trips in days for trip in trips], dtype=int).reshape(-1, 4)
    schedule = Schedule(
        np.r_[0, np.cumsum([len(trips) for trips in days])], *table.T, np.ones(len(table), int)
    )
    residents = Population(
        household_zone=np.array(homes),
        household_size=np.ones(count, int),
        household_weight=np.full(count, 50_000),
        household_first=np.arange(count + 1),
        household=np.arange(count),
        zone=np.array(homes),
        age=np.full(count, 3),
        key=np.arange(count) + 77,
    )
    return residents, schedule


def plan(
    days: list[list[tuple[int, int, int, int]]],
    homes: list[int] | None = None,
    role: int = population.COMMUTER,
    schools: list[tuple[bool, bool]] | None = None,
) -> tuple[journeys.Journeys, Schedule]:
    walk = grid()
    residents, schedule = people(days, homes or [0] * len(days))
    result = journeys.plan(
        0, residents, np.full(len(days), role), schedule, town(walk, schools), walk, A, 1
    )
    graph.directions(walk, result.ways)
    return result, schedule


def test_every_local_trip_gets_exactly_one_outcome() -> None:
    commute = day((480, 10, 0, WORK), (1000, 10, 0, HOME))
    result, schedule = plan([commute] * 200)
    assert result.trip.tolist() == list(range(400))
    assert set(result.status) == {WALKED, TOO_FAR, TOO_NEAR}
    speed = result.ways.distance[result.way[result.status == WALKED]] / 600
    assert speed.min() >= A.slowest_m_per_s and speed.max() <= A.fastest_m_per_s
    assert (result.way[result.status != WALKED] == -1).all()
    assert schedule.departure[:2].tolist() == [480, 1000], "the plan itself is never changed"
    # There and back is the same way, walked in both directions.
    there, back = slice(0, None, 2), slice(1, None, 2)
    assert (result.status[there] == result.status[back]).all()
    assert (result.way[there] == result.way[back]).all()
    walked = result.status[there] == WALKED
    assert (result.backwards[there][walked] != result.backwards[back][walked]).all()


def test_trips_to_and_from_other_communes_are_left_alone() -> None:
    result, _ = plan(
        [day((480, 30, 1, WORK), (1000, 30, 0, ERRAND), (1100, 10, 0, HOME)), day()], [0, 1]
    )
    assert result.trip.tolist() == [2]


def test_the_places_of_a_day_form_a_chain() -> None:
    days = [day((480, 9, 0, WORK), (720, 9, 0, HOME), (800, 9, 0, WORK), (1000, 9, 0, HOME))]
    result, _ = plan(days * 300)
    ways = result.ways
    for person in range(300):
        rows = [row for row in range(person * 4, person * 4 + 4) if result.way[row] >= 0]
        assert len(rows) in (0, 4), "home and work do not move during the day"
        ends = [
            (ways.start[result.way[row]], ways.end[result.way[row]])[
                :: -1 if result.backwards[row] else 1
            ]
            for row in rows
        ]
        for before, after in pairwise(ends):
            assert before[1] == after[0]


def test_a_level_without_school_has_no_place() -> None:
    lesson = [day((480, 10, 0, EDUCATION), (900, 10, 0, HOME))]
    result, _ = plan(lesson, role=population.STUDENT, schools=[(True, False)])
    assert result.status.tolist() == [NO_PLACE, NO_PLACE]
    pupil, _ = plan(lesson, role=population.PUPIL, schools=[(True, False)])
    assert NO_PLACE not in pupil.status


# --- finished files -------------------------------------------------------------------------------


def end_line(walks: dict[str, Any], walk: int, last: bool) -> tuple[int, int]:
    """Line at one end of a walk, and which of its ends lies there."""
    first = np.r_[0, np.cumsum(walks["wayLines"].astype(int))]
    code = int(walks["walkWay"][walk])
    at_end = last != bool(code % 2)
    line = int(walks["wayLine"][first[code // 2 + 1] - 1 if at_end else first[code // 2]])
    return line // 2, int(at_end != bool(line % 2))


def check(folder: Path) -> WalkManifest:
    """Reads the files again without the code that wrote them."""
    manifest = WalkManifest.model_validate_json((folder / "walks.json").read_text("utf-8"))
    header, table = read(folder / "population.bin")
    assert manifest.population_build_id == header["buildId"]
    owner = np.repeat(np.arange(len(table["personTrips"])), table["personTrips"])
    household = np.repeat(np.arange(len(table["householdSize"])), table["householdSize"])
    zone = np.repeat(np.arange(len(table["zoneNumber"])), table["zoneRecords"])[household]
    weight = table["householdWeight"][household]
    first = np.r_[True, owner[1:] != owner[:-1]]
    origin = np.where(first, zone[owner], np.roll(table["tripZone"], 1))

    for region in manifest.regions:
        info, walks = read(folder / region.path)
        assert info["populationBuildId"] == header["buildId"]
        assert info["commune"] == region.number
        home = int(np.flatnonzero(table["zoneNumber"] == region.number)[0])
        local = np.flatnonzero((origin == home) & (table["tripZone"] == home))
        assert (walks["tripRow"] == local).all()
        counts = np.bincount(walks["tripStatus"], minlength=len(config.STATUSES))
        assert counts.tolist() == region.by_status and counts.sum() == region.local_trips

        walked = local[walks["tripStatus"] == WALKED]
        choice = walks["walkWay"] // 2
        metres = walks["wayDecimetres"][choice] / 10
        speed = metres / (table["tripMinutes"][walked] * 60)
        assert speed.min() >= A.slowest_m_per_s - 1e-3
        assert speed.max() <= A.fastest_m_per_s + 1e-3
        assert region.walking_records == len(set(owner[walked]))
        assert region.weighted_walks == round(weight[owner[walked]].sum() / 1000)
        for point in region.checkpoints:
            start = table["tripDeparture"][walked].astype(int)
            on = (start <= point.minute) & (point.minute < start + table["tripMinutes"][walked])
            assert on.sum() == point.walking

        # Whoever walks twice in a row starts where the walk before ended.
        follows = np.flatnonzero((np.diff(walked) == 1) & (np.diff(owner[walked]) == 0))
        assert len(follows) > 20
        chain = [
            (end_line(walks, walk, True), end_line(walks, walk + 1, False)) for walk in follows
        ]

        # Follow every way point by point.
        steps = walks["lineSteps"].astype(int)
        begin = np.r_[0, np.cumsum(steps)]
        lines = [
            np.cumsum(
                np.vstack(
                    [
                        [walks["lineLon"][row], walks["lineLat"][row]],
                        np.column_stack([walks["stepLon"], walks["stepLat"]])[
                            begin[row] : begin[row + 1]
                        ],
                    ]
                ),
                axis=0,
            )
            for row in range(len(steps))
        ]
        for (before, tail), (after, head) in chain:
            assert (lines[before][-tail] == lines[after][-head]).all(), "a walker leaps"
        position = 0
        for size, tenths in zip(walks["wayLines"], walks["wayDecimetres"], strict=True):
            pieces = [
                lines[code // 2][:: -1 if code % 2 else 1]
                for code in walks["wayLine"][position : position + size]
            ]
            position += size
            for before, after in pairwise(pieces):
                assert (before[-1] == after[0]).all(), "a way leaps"
            path = np.vstack(pieces) / 1e6
            east = np.diff(path[:, 0]) * 111_320 * np.cos(np.radians(path[0, 1]))
            length = np.hypot(east, np.diff(path[:, 1]) * 111_170).sum()
            assert length == pytest.approx(tenths / 10, rel=0.01)
        assert position == len(walks["wayLine"])
    return manifest


def test_walks_of_the_extract(built: Built) -> None:
    manifest = check(built[0])
    assert [region.number for region in manifest.regions] == [3001]
    assert manifest.regions[0].by_status[WALKED] > 50


def test_published_walks() -> None:
    manifest = check(paths.WEB_DATA)
    assert [region.number for region in manifest.regions] == list(config.REGIONS)
    assert sum(region.by_status[WALKED] for region in manifest.regions) > 2000
    for region in manifest.regions:
        assert region.network.connected_share_settled >= 0.97


def test_every_assumption_is_explained() -> None:
    assert set(Assumptions.__dataclass_fields__) == set(config.NOTES)
