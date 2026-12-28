"""The network each mode may use, and the rules a matched path has to pass."""

from dataclasses import dataclass
from typing import Any

import geopandas as gpd
import numpy as np
import shapely

from atlas_geo.adapters.transport import NODE_MISMATCH_M
from atlas_geo.report import Report
from atlas_geo.transit.network import Network, from_geometry, from_nodes

STANDARD, METRE = "1435 mm", "1000 mm"
MIXED = "1000 and 1435 mm"
# A line end farther than this from its node is moved to a nearer node, if there is one.
NODE_REPAIR_M = 100.0


@dataclass(frozen=True)
class Rules:
    """How stops are placed on a network and what a plausible path looks like."""

    tolerance_m: float
    margin_m: float
    limit: int
    # Cost of moving a stop by one metre, in the unit of the network's weights.
    penalty_per_m: float
    top_speed_kmh: float
    # A path may be this many times longer than the straight line, plus a fixed allowance.
    detour: float
    detour_base_m: float
    # Highest cost worth searching for, per metre of straight distance and fixed.
    search_per_m: float = float("inf")
    search_base: float = 0.0


# Rail, boats and cableways count metres. Roads count seconds, so that main roads are preferred.
RULES = {
    # The highest scheduled speed in Switzerland is 200 km/h, in the base tunnels.
    "rail": Rules(250, 60, 4, 3, 210, detour=6, detour_base_m=1500),
    "tram": Rules(60, 30, 4, 3, 80, detour=2.5, detour_base_m=300),
    # Hairpin roads can be several times longer than the straight line.
    "bus": Rules(
        50, 25, 5, 1, 100, detour=6, detour_base_m=1500, search_per_m=1.0, search_base=180
    ),
    "ferry": Rules(400, 200, 6, 2, 60, detour=3, detour_base_m=1000),
    "cableway": Rules(120, 60, 6, 3, 50, detour=2, detour_base_m=200),
}


def rail(segments: gpd.GeoDataFrame, nodes: gpd.GeoDataFrame, report: Report) -> list[Network]:
    """One network per gauge, because a train cannot change it. Dual-gauge track belongs to both."""
    points = nodes.geometry.values
    numbers = nodes["number"].to_numpy()
    row = {int(number): index for index, number in enumerate(numbers)}
    lines = shapely.line_merge(segments.geometry.values)
    if not (shapely.get_type_id(lines) == 1).all():
        raise ValueError("a rail segment is not one connected line")
    start = segments["from_number"].map(row).to_numpy(copy=True)
    end = segments["to_number"].map(row).to_numpy(copy=True)
    first, last = shapely.get_point(lines, 0), shapely.get_point(lines, -1)
    # Some lines run against their node order.
    forward = shapely.distance(first, points[start]) + shapely.distance(last, points[end])
    backward = shapely.distance(last, points[start]) + shapely.distance(first, points[end])
    lines = np.where(backward < forward, shapely.reverse(lines), lines)
    first, last = shapely.get_point(lines, 0), shapely.get_point(lines, -1)

    tree = shapely.STRtree(points)
    count = len(points)
    moved = cut = 0
    for side, tips in ((start, first), (end, last)):
        gap = shapely.distance(tips, points[side])
        for index in np.flatnonzero(gap > NODE_REPAIR_M):
            nearest = int(tree.nearest(tips[index]))
            if shapely.distance(tips[index], points[nearest]) <= NODE_REPAIR_M:
                side[index] = nearest
                moved += 1
            elif gap[index] > NODE_MISMATCH_M:
                # Nothing is near, so the line gets an end of its own instead of a wrong one.
                side[index] = count
                count += 1
                cut += 1
    report.count("transit_rail_graph", nodes=len(points), ends_moved=moved, ends_detached=cut)

    # Detached ends have no number, so their position is never asked for.
    places = np.r_[points, np.full(count - len(points), None)]
    gauge = segments["gauge"].to_numpy()
    others = sorted(set(gauge) - {STANDARD, METRE, MIXED})
    networks = []
    for accepted in [(STANDARD, MIXED), (METRE, MIXED), *((other,) for other in others)]:
        keep = np.isin(gauge, accepted)
        if keep.any():
            networks.append(
                from_nodes(
                    lines[keep], start[keep], end[keep], np.ones(keep.sum()), count, row, places
                )
            )
    return networks


def tracks(lines: gpd.GeoDataFrame) -> list[Network]:
    """Single tracks per gauge. They fill in where the network above lacks a section."""
    geometry = shapely.line_merge(lines.geometry.values)
    gauge = lines["gauge"].to_numpy()
    networks = []
    for accepted in [(STANDARD, MIXED), (METRE, MIXED)]:
        keep = np.isin(gauge, accepted) & (shapely.get_type_id(geometry) == 1)
        if keep.any():
            networks.append(from_geometry(geometry[keep], np.ones(keep.sum()), rank=1))
    return networks


def road(roads: gpd.GeoDataFrame) -> Network:
    lines = shapely.line_merge(roads.geometry.values)
    keep = (shapely.get_type_id(lines) == 1) & (shapely.length(lines) > 0)
    return from_geometry(lines[keep], 3.6 / roads["speed_kmh"].to_numpy()[keep])


def ferry(routes: gpd.GeoDataFrame) -> Network:
    """Boats may change from one drawn line to another where these cross or nearly meet."""
    lines = _parts(shapely.node(shapely.union_all(routes.geometry.values)))
    return from_geometry(lines, np.ones(len(lines)), bridge_m=150)


def cableway(lines: gpd.GeoDataFrame) -> Network:
    """Sections that end in the same station are bridged, so a journey can continue there."""
    parts = _parts(shapely.line_merge(lines.geometry.values))
    return from_geometry(parts, np.ones(len(parts)), bridge_m=100)


def _parts(geometry: Any) -> Any:
    parts = shapely.get_parts(geometry)
    return parts[shapely.length(parts) > 0]
