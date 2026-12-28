from itertools import pairwise
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import pytest
import shapely
from transit_feed import load, times, trips

from atlas_geo.report import Report
from atlas_geo.transit import matching, networks
from atlas_geo.transit.network import Network, Routing, from_geometry, route, snap


def lines(*coordinates: list[tuple[float, float]]) -> Any:
    return np.array([shapely.LineString(line) for line in coordinates], dtype=object)


def match(network: Network, stops: list[tuple[float, float]], *patterns: list[int]) -> Routing:
    points = np.asarray(shapely.points(stops))
    places = snap(
        network, points, np.zeros(len(stops)), tolerance_m=30, margin_m=30, limit=4, penalty_per_m=1
    )
    first = np.r_[0, np.cumsum([len(pattern) for pattern in patterns])]
    flat = np.array([stop for pattern in patterns for stop in pattern])
    return route(network, places, first, flat, lambda origin, _: np.full(len(origin), np.inf))


def path(routing: Routing, position: int = 0) -> list[tuple[float, float]]:
    line = shapely.remove_repeated_points(routing.paths[routing.leg_of[position]])
    return [(round(x, 1), round(y, 1)) for x, y in line.coords]


SQUARE = lines(
    [(0, 0), (100, 0)], [(100, 0), (100, 100)], [(100, 100), (0, 100)], [(0, 100), (0, 0)]
)


def test_path_follows_the_network_in_travel_direction() -> None:
    network = from_geometry(SQUARE, np.ones(4))
    routing = match(network, [(50, 5), (105, 50)], [0, 1], [1, 0])
    assert path(routing, 0) == [(50, 0), (100, 0), (100, 50)]
    assert path(routing, 2) == [(100, 50), (100, 0), (50, 0)]


def test_stops_on_the_same_line_need_no_node() -> None:
    network = from_geometry(SQUARE, np.ones(4))
    assert path(match(network, [(80, 1), (20, 1)], [0, 1])) == [(80, 0), (20, 0)]


def test_expensive_lines_are_avoided() -> None:
    shortcut = np.r_[SQUARE, lines([(0, 0), (100, 100)])]
    cheap = from_geometry(shortcut, np.ones(5))
    dear = from_geometry(shortcut, np.array([1, 1, 1, 1, 3]))
    stops = [(0.0, 0.0), (100.0, 100.0)]
    assert len(path(match(cheap, stops, [0, 1]))) == 2
    assert len(path(match(dear, stops, [0, 1]))) == 3


def test_loop_passes_the_same_stop_twice() -> None:
    network = from_geometry(SQUARE, np.ones(4))
    stops = [(50.0, 0.0), (100.0, 50.0), (50.0, 100.0), (0.0, 50.0)]
    routing = match(network, stops, [0, 1, 2, 3, 0])
    legs = [routing.paths[leg] for leg in routing.leg_of[:4]]
    assert sum(leg.length for leg in legs) == pytest.approx(400)
    for before, after in pairwise(legs):
        assert before.coords[-1] == after.coords[0], "legs join without a jump"


def test_whole_journey_decides_between_parallel_streets() -> None:
    """The middle stop is nearer to the side street, but only the main street leads on."""
    network = from_geometry(
        lines([(0, 0), (1000, 0)], [(400, 12), (600, 12)], [(400, 12), (400, 500)]), np.ones(3)
    )
    routing = match(network, [(100, 0), (500, 8), (900, 0)], [0, 1, 2])
    assert routing.missing.tolist() == [0]
    assert path(routing, 0) == [(100, 0), (500, 0)]


def test_unreachable_and_distant_stops_have_no_path() -> None:
    network = from_geometry(lines([(0, 0), (100, 0)], [(500, 0), (600, 0)]), np.ones(2))
    routing = match(network, [(50, 0), (550, 0), (50, 900)], [0, 1], [0, 2])
    assert routing.missing.tolist() == [1, 1]
    assert (routing.leg_of == -1).all()


def test_bridge_joins_separate_sections_only() -> None:
    sections = lines([(0, 0), (100, 0)], [(140, 0), (240, 0)])
    stops = [(0.0, 0.0), (240.0, 0.0)]
    assert match(from_geometry(sections, np.ones(2)), stops, [0, 1]).missing.tolist() == [1]
    bridged = from_geometry(sections, np.ones(2), bridge_m=50)
    assert path(match(bridged, stops, [0, 1])) == [(0, 0), (100, 0), (140, 0), (240, 0)]
    # A line that nearly closes on itself is not a network with two parts.
    hook = lines([(0, 0), (100, 0), (100, 30), (0, 30)])
    assert len(from_geometry(hook, np.ones(1), bridge_m=50).lines) == 1


def _rail(gauges: list[str], ends: list[tuple[int, int]], geometry: Any) -> list[Network]:
    segments = gpd.GeoDataFrame(
        {
            "gauge": gauges,
            "from_number": [start for start, _ in ends],
            "to_number": [end for _, end in ends],
        },
        geometry=geometry,
        crs="EPSG:2056",
    )
    nodes = gpd.GeoDataFrame(
        {"number": [1, 2, 3, 4]},
        geometry=shapely.points([(0, 0), (100, 0), (200, 0), (90_000, 0)]),
        crs="EPSG:2056",
    )
    return networks.rail(segments, nodes, Report())


def test_trains_cannot_change_gauge() -> None:
    both = _rail(
        ["1435 mm", "1000 mm"], [(1, 2), (2, 3)], lines([(0, 0), (99, 0)], [(101, 0), (200, 0)])
    )
    stops = [(0.0, 0.0), (200.0, 0.0)]
    assert [match(network, stops, [0, 1]).missing.tolist() for network in both] == [[1], [1]]
    dual = _rail(
        ["1435 mm", "1000 and 1435 mm"],
        [(1, 2), (2, 3)],
        lines([(0, 0), (99, 0)], [(101, 0), (200, 0)]),
    )
    assert match(dual[0], stops, [0, 1]).missing.tolist() == [0]


def test_line_drawn_against_its_node_order_is_turned() -> None:
    network = _rail(
        ["1435 mm"] * 2, [(1, 2), (2, 3)], lines([(100, 0), (0, 0)], [(100, 0), (200, 0)])
    )
    assert path(match(network[0], [(0, 0), (200, 0)], [0, 1])) == [(0, 0), (100, 0), (200, 0)]


def test_node_with_the_right_number_in_the_wrong_place_is_not_used() -> None:
    segments = lines([(0, 0), (100, 0)], [(100, 0), (200, 0)], [(200, 0), (90_000, 0)])
    network = _rail(["1435 mm"] * 3, [(1, 2), (2, 3), (3, 4)], segments)[0]
    points = np.asarray(shapely.points([(150, 5), (1200, 5)]))
    places = snap(
        network, points, np.array([3, 3]), tolerance_m=30, margin_m=30, limit=4, penalty_per_m=1
    )
    assert places.distance[places.first[0]] == pytest.approx(50.2, abs=0.1)
    assert places.offset[places.first[1]] == pytest.approx(1000), "on the line, not at the node"


def test_detour_around_a_gap_gives_way_to_the_tracks(tmp_path: Path) -> None:
    """B and C are 4 km apart. The preferred network only connects them over 14 km."""
    stops = "stop_id,stop_name,stop_lat,stop_lon,platform_code,didok\n" + "".join(
        f"{name},{name},47.0,8.0,,850000{number}\n" for number, name in enumerate("ABC", 1)
    )
    feed, report = load(
        tmp_path,
        stops=stops,
        trips=trips("R,W,t1,,1"),
        stop_times=times(
            "t1,08:00:00,08:00:00,A,1", "t1,08:05:00,08:05:00,B,2", "t1,08:20:00,08:20:00,C,3"
        ),
    )
    points = np.asarray(shapely.points([(0, 0), (4000, 0), (8000, 0)]))
    around = [(4000.0, 0.0), (4000.0, 5000.0), (8000.0, 5000.0), (8000.0, 0.0)]
    official = from_geometry(lines([(0, 0), (4000, 0)], around), np.ones(2))
    tracks = from_geometry(lines([(0, 9), (4000, 9)], [(4000, 9), (8000, 9)]), np.ones(2), rank=1)

    alone = matching.match("rail", feed, points, [official], report)
    assert alone.lines[-1].length == pytest.approx(14_000), "plausible as long as nothing is known"
    found = matching.match("rail", feed, points, [official, tracks], report)
    assert [round(line.length) for line in found.lines] == [4000, 4000]
    assert report.counts["transit_paths_rail"]["detours_around_gaps_refused"] == 1


def test_wrong_node_reference_does_not_create_a_leap() -> None:
    """The source names node 4, 90 km away, for a line that ends at node 3."""
    network = _rail(
        ["1435 mm"] * 2, [(1, 2), (2, 4)], lines([(0, 0), (100, 0)], [(100, 0), (199, 0)])
    )
    routing = match(network[0], [(0, 0), (199, 0)], [0, 1])
    assert shapely.length(routing.paths[0]) == pytest.approx(199)
