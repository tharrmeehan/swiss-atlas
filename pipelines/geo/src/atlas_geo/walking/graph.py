"""The walking network of a region: lines that meet at a shared end, and nothing else.

Two lines that cross without a common end stay separate, whether or not one is a bridge. Loose ends
are never joined, however close they are.
"""

from dataclasses import dataclass
from typing import Any

import geopandas as gpd
import numpy as np
import shapely

from atlas_geo.transit.network import Network, NodePaths, between_nodes, from_geometry, parts
from atlas_geo.walking import profile
from atlas_geo.walking.config import Assumptions

# Lines that meet at different heights would be a bridge joined to the road below it.
HEIGHT_TOLERANCE_M = 0.5


@dataclass(frozen=True)
class WalkNetwork:
    network: Network
    # Rows of the network's lines: id in the source, kind and structure.
    streets: gpd.GeoDataFrame
    # Nodes that belong to the largest connected part.
    connected: Any
    counts: dict[str, Any]


def build(streets: gpd.GeoDataFrame, assumptions: Assumptions) -> WalkNetwork:
    """`streets` still have heights, which are only used to check how lines meet."""
    refusal = profile.refusal(streets)
    length = streets.geometry.length
    used = streets[refusal == ""].reset_index(drop=True)
    lines = shapely.line_merge(used.geometry.values)
    whole = (shapely.get_type_id(lines) == 1) & (shapely.length(lines) > 0)
    used, lines = used[whole].reset_index(drop=True), lines[whole]
    network = from_geometry(shapely.force_2d(lines), profile.weight(used, assumptions))
    label = parts(network)
    share = np.bincount(label[network.start], network.length)
    connected = label == int(np.argmax(share))
    reasons = {str(reason) for reason in refusal if reason}
    return WalkNetwork(
        network=network,
        streets=used,
        connected=connected,
        counts={
            "lines": len(lines),
            "nodes": len(network.first) - 1,
            "length_km": round(float(network.length.sum()) / 1000, 1),
            "parts": len(share),
            "connected_share": round(float(share.max() / share.sum()), 4),
            "excluded_km": {
                reason: round(float(length[refusal == reason].sum()) / 1000, 1)
                for reason in sorted(reasons)
            },
            "broken_lines": int((~whole).sum()),
            "largest_height_gap_m": round(_height_gap(network, lines), 2),
        },
    )


def _height_gap(network: Network, lines: Any) -> float:
    """Largest difference in height between line ends that share a node."""
    ends = [shapely.get_z(shapely.get_point(lines, position)) for position in (0, -1)]
    node, height = np.r_[network.start, network.end], np.concatenate(ends)
    low, high = np.full(len(network.first) - 1, np.inf), np.full(len(network.first) - 1, -np.inf)
    np.minimum.at(low, node, height)
    np.maximum.at(high, node, height)
    return float((high - low).max())


@dataclass(frozen=True)
class Ways:
    """Distinct ways between two nodes, each from the lower to the higher node number."""

    paths: NodePaths
    start: Any
    end: Any
    distance: Any


def ways(walk: WalkNetwork, start: Any, end: Any, furthest: Any, assumptions: Assumptions) -> Ways:
    """Search each pair once. `furthest` is the greatest distance in metres worth finding."""
    # A way may cost more than its distance, never less, so this limit loses nothing.
    paths = between_nodes(walk.network, start, end, furthest * assumptions.large_road_factor)
    rows = np.repeat(np.arange(len(start)), np.diff(paths.first))
    distance = np.bincount(rows, walk.network.length[paths.lines], len(start))
    return Ways(paths, start, end, np.where(paths.found, distance, np.inf))


def directions(walk: WalkNetwork, ways: Ways) -> Any:
    """Whether each line of each way is walked against the direction it is drawn in.

    Raises when two lines that follow each other do not share a node.
    """
    network, lines = walk.network, ways.paths.lines
    against = np.zeros(len(lines), dtype=np.bool_)
    for way in range(len(ways.start)):
        node = ways.start[way]
        for row in range(ways.paths.first[way], ways.paths.first[way + 1]):
            start, end = network.start[lines[row]], network.end[lines[row]]
            if node not in (start, end):
                raise ValueError(f"way {way} leaps to line {lines[row]}")
            against[row] = node != start
            node = start if against[row] else end
        if ways.paths.found[way] and node != ways.end[way]:
            raise ValueError(f"way {way} does not reach its end")
    return against
