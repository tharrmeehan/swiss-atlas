"""Points on public streets where cars start and arrive. They are drawn, and are no addresses."""

from dataclasses import dataclass
from typing import Any

import numpy as np
import shapely

from atlas_geo.population.draws import uniform
from atlas_geo.roads import profile
from atlas_geo.roads.config import Assumptions
from atlas_geo.roads.graph import RoadNetwork
from atlas_geo.roads.search import SHARE, Points

# In thousandths of a street.
_STEP = 25


@dataclass(frozen=True)
class Anchors:
    """Streets that may be drawn per zone: rows first[z]:first[z + 1].

    `line` grows from 0 to 1 within each zone, by the share of buildings along each street.
    """

    first: Any
    segment: Any
    line: Any
    margin: float
    counts: dict[str, Any]

    def draw(self, seed: int, step: str, zone: Any, *keys: Any) -> Points:
        """One point per row. Segment -1 where the zone has no usable street."""
        zone = np.asarray(zone)
        position = uniform(seed, step, *keys)
        low, high = self.first[zone], self.first[zone + 1]
        # The zones follow each other, so one sorted line serves all of them.
        owner = np.repeat(np.arange(len(self.first) - 1), np.diff(self.first))
        row = np.searchsorted(owner + self.line, zone + position, side="right")
        row = np.clip(row, low, np.maximum(high - 1, low))
        known = high > low
        segment = np.where(known, self.segment[np.minimum(row, len(self.segment) - 1)], -1)
        along = uniform(seed, f"{step}/along", *keys)
        share = self.margin + along * (1 - 2 * self.margin)
        # Coarse steps, because millions of exact points would be a large part of the files.
        share = np.round(share * SHARE / _STEP).astype(np.int64) * _STEP
        return Points(segment.astype(np.int64), share)


def find(network: RoadNetwork, communes: Any, buildings: Any, assumptions: Assumptions) -> Anchors:
    """`communes` are the areas of the zones, in their order; None where no car may start.

    Every building counts for its nearest street. Because cars start on the street, no way across a
    river or railway has to be invented between the two.
    """
    segments = network.segments
    local = np.isin(
        segments.kind, [profile.KIND_ORDER.index(kind) for kind in sorted(profile.LOCAL)]
    )
    # A tunnel or bridge is near many buildings and leads to none of them.
    street = local & ~segments.tunnel & ~segments.bridge & segments.allowed.any(axis=1)
    rows = np.flatnonzero(street)
    building, nearest = shapely.STRtree(segments.lines[rows]).query_nearest(
        buildings, max_distance=assumptions.building_distance_m, all_matches=False
    )
    weight = np.bincount(rows[nearest], minlength=len(segments))
    connected = network.connected.reshape(-1, 2).any(axis=1)
    used = np.flatnonzero(weight > 0)
    middle = shapely.line_interpolate_point(segments.lines[used], 0.5, normalized=True)

    first, chosen, line = [0], [], []
    built, joined = 0.0, 0.0
    empty = 0
    tree = shapely.STRtree(middle)
    for area in communes:
        inside = (
            np.empty(0, np.int64)
            if area is None
            else used[np.sort(tree.query(area, predicate="contains"))]
        )
        usable = inside[connected[inside]]
        built += float(segments.length[inside].sum())
        joined += float(segments.length[usable].sum())
        total = np.cumsum(weight[usable], dtype=float)
        chosen.append(usable)
        line.append(total / total[-1] if len(total) else total)
        first.append(first[-1] + len(usable))
        empty += area is not None and not len(usable)
    return Anchors(
        first=np.array(first),
        segment=np.concatenate(chosen),
        line=np.concatenate(line),
        margin=assumptions.anchor_margin,
        counts={
            "buildings": len(buildings),
            "buildings_without_street": len(buildings) - len(building),
            "streets": int(sum(len(part) for part in chosen)),
            "built_up_km": round(built / 1000, 1),
            "connected_share_built_up": round(joined / built, 4) if built else 0.0,
            "communes_without_street": empty,
        },
    )
