"""One possible drive for somebody who has not decided how to travel yet.

This is the interface for later releases that choose between walking, public transport and a car. It
proposes and explains; it neither assigns a car nor changes a trip.
"""

from dataclasses import dataclass
from typing import Any, Literal

import numpy as np

from atlas_geo.roads import search
from atlas_geo.roads.graph import RoadNetwork
from atlas_geo.roads.search import SHARE, Points

Reason = Literal["no_anchor", "unreachable", "edge_of_extract", "too_late"]
Flag = Literal["limit_not_mapped", "leaves_region"]


@dataclass(frozen=True)
class Request:
    """Points are (segment, thousandths of its length as drawn). `demand` is handed through."""

    demand: int
    origin: tuple[int, int]
    destination: tuple[int, int]
    departure_ms: int
    latest_arrival_ms: int | None = None


@dataclass(frozen=True)
class CarLeg:
    demand: int
    departure_ms: int
    arrival_ms: int
    distance_m: float
    # Directed edges in order, and where the first is joined and the last left. Their geometry and
    # keys are in `network.segments`.
    edges: tuple[int, ...]
    begin: int
    end: int
    flags: tuple[Flag, ...]


def propose(
    network: RoadNetwork, request: Request, at_edge: Any, inside: Any
) -> CarLeg | tuple[Reason, ...]:
    """The quickest free drive, or every reason why there is none that can be relied on."""
    ends = (request.origin, request.destination)
    if any(not (0 <= row < len(network.segments) and 0 <= at <= SHARE) for row, at in ends):
        return ("no_anchor",)
    origin, target = (Points(np.array([row]), np.array([at])) for row, at in ends)
    route = search.search(network, origin, target)
    if not route.found[0]:
        return ("unreachable",)
    rows = route.edge >> 1
    spent = int((search.driving_ms(network, route) + route.lost).sum())
    arrival = request.departure_ms + spent
    reasons: list[Reason] = []
    if at_edge[rows].any():
        reasons.append("edge_of_extract")
    if request.latest_arrival_ms is not None and arrival > request.latest_arrival_ms:
        reasons.append("too_late")
    if reasons:
        return tuple(reasons)
    flags: list[Flag] = []
    if (network.segments.limit.reshape(-1)[route.edge] < 0).any():
        flags.append("limit_not_mapped")
    if not inside[rows].all():
        flags.append("leaves_region")
    return CarLeg(
        demand=request.demand,
        departure_ms=request.departure_ms,
        arrival_ms=arrival,
        distance_m=float(search.metres(network, route).sum()),
        edges=tuple(route.edge.tolist()),
        begin=int(route.begin[0]),
        end=int(route.end[0]),
        flags=tuple(flags),
    )
