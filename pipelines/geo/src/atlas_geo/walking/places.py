"""Junctions that stand for homes and activities. They are neither addresses nor real workplaces."""

from dataclasses import dataclass
from typing import Any

import geopandas as gpd
import numpy as np
import shapely

from atlas_geo.population.draws import uniform
from atlas_geo.walking.config import Assumptions
from atlas_geo.walking.graph import WalkNetwork


@dataclass(frozen=True)
class Candidates:
    """Nodes that may be drawn, with the cumulated chance of each."""

    node: Any
    line: Any

    def draw(self, seed: int, step: str, *keys: Any) -> Any:
        """One node per key, or -1 where nothing can be drawn."""
        position = uniform(seed, step, *keys)
        if not len(self.node):
            return np.full(len(position), -1)
        row = np.searchsorted(self.line, position, side="right")
        return self.node[np.minimum(row, len(self.node) - 1)]


def _candidates(node: Any, weight: Any) -> Candidates:
    line = np.cumsum(weight, dtype=float)
    return Candidates(node, line / line[-1] if len(line) else line)


@dataclass(frozen=True)
class Places:
    built_up: Candidates
    compulsory_school: Candidates
    later_school: Candidates
    counts: dict[str, int]


def find(
    walk: WalkNetwork,
    commune: Any,
    settlement: Any,
    closed: Any,
    buildings: Any,
    schools: gpd.GeoDataFrame,
    assumptions: Assumptions,
) -> Places:
    """Junctions on the connected network, inside the commune and among buildings."""
    points = walk.network.nodes
    inside = shapely.intersects(commune, points)
    reachable = inside & walk.connected
    settled = _within_any(points, settlement)
    shut = _within_any(points, closed)
    near = np.bincount(
        shapely.STRtree(buildings).query(
            points, predicate="dwithin", distance=assumptions.building_radius_m
        )[0],
        minlength=len(points),
    )
    dense = near >= assumptions.least_buildings
    usable = reachable & settled & ~shut & dense
    nodes = np.flatnonzero(usable)
    built_up = inside & settled & ~shut & dense
    return Places(
        built_up=_candidates(nodes, near[nodes]),
        compulsory_school=_school(walk, reachable, schools[schools["compulsory"]], assumptions),
        later_school=_school(walk, reachable, schools[schools["later"]], assumptions),
        counts={
            "junctions_in_commune": int(inside.sum()),
            "not_connected": int((inside & ~walk.connected).sum()),
            "outside_settlement": int((reachable & ~settled).sum()),
            "on_closed_ground": int((reachable & settled & shut).sum()),
            "too_few_buildings": int((reachable & settled & ~shut & ~dense).sum()),
            "usable": len(nodes),
            "built_up": int(built_up.sum()),
            "school_grounds": len(schools),
            "school_grounds_without_level": int((~schools["compulsory"] & ~schools["later"]).sum()),
        },
    )


def _within_any(points: Any, areas: Any) -> Any:
    hit = np.zeros(len(points), dtype=np.bool_)
    hit[shapely.STRtree(areas).query(points, predicate="intersects")[0]] = True
    return hit


def _school(
    walk: WalkNetwork, reachable: Any, grounds: gpd.GeoDataFrame, assumptions: Assumptions
) -> Candidates:
    """The nearest junction of each school ground. All grounds are equally likely."""
    nodes = np.flatnonzero(reachable)
    if not len(nodes) or grounds.empty:
        return _candidates(np.empty(0, dtype=np.int64), np.empty(0))
    _, nearest = shapely.STRtree(walk.network.nodes[nodes]).query_nearest(
        grounds.geometry.values, max_distance=assumptions.school_distance_m, all_matches=False
    )
    node, count = np.unique(nodes[nearest], return_counts=True)
    return _candidates(node, count)
