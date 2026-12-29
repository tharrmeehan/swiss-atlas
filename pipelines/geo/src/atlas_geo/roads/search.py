"""The quickest route between two points on the network, for one car on an empty road.

Costs are whole milliseconds, so adding them up in any order gives the same sum, and two builds
choose the same route.
"""

import hashlib
import os
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from heapq import heappop, heappush
from pathlib import Path
from typing import Any

import numba
import numpy as np

from atlas_geo.roads.config import PROFILE_VERSION
from atlas_geo.roads.graph import RoadNetwork

# Positions on a segment are thousandths of its length.
SHARE = 1000
_CHUNK = 64


@dataclass(frozen=True)
class Points:
    """Places on roads: a segment, and how far along it as drawn, in thousandths."""

    segment: Any
    share: Any

    def __getitem__(self, rows: Any) -> "Points":
        return Points(self.segment[rows], self.share[rows])

    def __len__(self) -> int:
        return len(self.segment)


@dataclass(frozen=True)
class Routes:
    """Route r uses the directed edges `edge[first[r]:first[r + 1]]`. Without a route it has none.

    The car joins the first edge at `begin[r]` and leaves the last one at `end[r]`, in thousandths
    of the edge in the direction of travel. `lost` is the time spent at the end of an edge before
    the next one begins, and zero at the end of the route.
    """

    first: Any
    edge: Any
    lost: Any
    begin: Any
    end: Any

    @property
    def found(self) -> Any:
        return np.diff(self.first) > 0

    def take(self, rows: Any) -> "Routes":
        size = np.diff(self.first)[rows]
        first = np.r_[0, np.cumsum(size)]
        keep = np.repeat(self.first[:-1][rows] - first[:-1], size) + np.arange(first[-1])
        return Routes(first, self.edge[keep], self.lost[keep], self.begin[rows], self.end[rows])


def shares(routes: Routes) -> tuple[Any, Any]:
    """Where every edge of every route is joined and left."""
    begin = np.zeros(len(routes.edge), dtype=np.int64)
    end = np.full(len(routes.edge), SHARE, dtype=np.int64)
    found = routes.found
    begin[routes.first[:-1][found]] = routes.begin[found]
    end[routes.first[1:][found] - 1] = routes.end[found]
    return begin, end


def driving_ms(network: RoadNetwork, routes: Routes) -> Any:
    """Milliseconds of movement on every edge of every route."""
    begin, end = shares(routes)
    whole = network.segments.milliseconds.reshape(-1)[routes.edge]
    return whole * end // SHARE - whole * begin // SHARE


def metres(network: RoadNetwork, routes: Routes) -> Any:
    begin, end = shares(routes)
    return network.segments.length[routes.edge >> 1] * (end - begin) / SHARE


@numba.njit(cache=True, nogil=True)
def _search(  # type: ignore[no-untyped-def]
    edge, first, following, lost, whole, allowed, tip, slowness, a, a_share, b, b_share
):
    """A* from every point of `a` to the one of `b`. Edge b counts up to the point on it."""
    count = len(edge)
    cost = np.full(count, np.int64(1) << 60)
    before = np.full(count, np.int64(-1))
    wait = np.zeros(count, np.int64)
    used = [np.int64(0) for _ in range(0)]
    waits = [np.int64(0) for _ in range(0)]
    bounds = np.zeros(len(a) + 1, np.int64)
    for row in range(len(a)):
        visited = [np.int64(0) for _ in range(0)]
        heap = [(np.int64(0), np.int64(0), np.int64(0)) for _ in range(0)]
        best = np.int64(1) << 60
        last, final, final_wait = np.int64(-1), np.int64(-1), np.int64(0)
        # Both ends of the target are close enough together to aim at the nearer one.
        gx, gy = tip[2 * b[row]], tip[2 * b[row] + 1]
        for direction in range(2):
            state = 2 * a[row] + direction
            if not allowed[state]:
                continue
            here = a_share[row] if direction == 0 else SHARE - a_share[row]
            passed = whole[state] * here // SHARE
            if a[row] == b[row]:
                there = b_share[row] if direction == 0 else SHARE - b_share[row]
                if there >= here:
                    direct = whole[state] * there // SHARE - passed
                    if direct < best:
                        best, last, final = direct, np.int64(-1), np.int64(state)
            cost[state] = whole[state] - passed
            visited.append(np.int64(state))
            heappush(heap, (cost[state], cost[state], np.int64(state)))
        while heap:
            estimate, reached, state = heappop(heap)
            if estimate >= best:
                break
            if reached > cost[state]:
                continue
            for position in range(first[state], first[state + 1]):
                other = following[position]
                along = edge[other]
                arrival = reached + lost[position]
                if along >> 1 == b[row]:
                    there = b_share[row] if along & 1 == 0 else SHARE - b_share[row]
                    total = arrival + whole[along] * there // SHARE
                    if total < best:
                        best, last, final = total, state, along
                        final_wait = lost[position]
                total = arrival + whole[along]
                if total < cost[other]:
                    if cost[other] == np.int64(1) << 60:
                        visited.append(other)
                    cost[other] = total
                    before[other] = state
                    wait[other] = lost[position]
                    x, y = tip[along]
                    left = min(np.hypot(x - gx[0], y - gx[1]), np.hypot(x - gy[0], y - gy[1]))
                    heappush(heap, (total + np.int64(left * slowness), total, other))
        if final >= 0:
            begin = len(used)
            used.append(final)
            waits.append(np.int64(0))
            state, pause = last, final_wait
            while state >= 0:
                used.append(edge[state])
                waits.append(pause)
                pause = wait[state]
                state = before[state]
            used[begin:] = used[begin:][::-1]
            waits[begin:] = waits[begin:][::-1]
        bounds[row + 1] = len(used)
        for state in visited:
            cost[state] = np.int64(1) << 60
            before[state] = -1
    return bounds, np.array(used, dtype=np.int64), np.array(waits, dtype=np.int64)


def search(network: RoadNetwork, origin: Points, target: Points) -> Routes:
    """One route per pair. The way back is a pair of its own, because it can take other roads."""
    segments = network.segments
    whole = segments.milliseconds.reshape(-1)
    allowed = segments.allowed.reshape(-1)
    tip = network.nodes[network.head]
    # No road is quicker than this, so the straight line at this speed never overestimates. The
    # small discount covers the rounding of lengths and times.
    slowness = float((whole / np.repeat(segments.length, 2))[allowed].min()) * 0.999
    chunks = [slice(low, low + _CHUNK) for low in range(0, len(origin), _CHUNK)]

    def run(rows: slice) -> Any:
        return _search(
            network.edge, network.first, network.following, network.lost, whole, allowed, tip,
            slowness, origin.segment[rows], origin.share[rows],
            target.segment[rows], target.share[rows],
        )  # fmt: skip

    with ThreadPoolExecutor(os.cpu_count() or 1) as pool:
        parts = list(pool.map(run, chunks))
    size = np.concatenate([np.diff(bounds) for bounds, _, _ in parts] or [np.empty(0, np.int64)])
    edge = np.concatenate([part for _, part, _ in parts] or [np.empty(0, np.int64)])
    lost = np.concatenate([part for _, _, part in parts] or [np.empty(0, np.int64)])
    first = np.r_[0, np.cumsum(size)].astype(np.int64)
    begin, end = np.zeros(len(origin), np.int64), np.zeros(len(origin), np.int64)
    found = np.flatnonzero(size)
    start_against = edge[first[found]] & 1 == 1
    end_against = edge[first[found + 1] - 1] & 1 == 1
    begin[found] = np.where(start_against, SHARE - origin.share[found], origin.share[found])
    end[found] = np.where(end_against, SHARE - target.share[found], target.share[found])
    return Routes(first, edge, lost, begin, end)


# --- cache ----------------------------------------------------------------------------------------


def cached(
    network: RoadNetwork, origin: Points, target: Points, folder: Path, cost_policy: str
) -> tuple[Routes, dict[str, int]]:
    """Search every distinct ordered pair once, and keep the results for the next build.

    A stored result is only used for the same network with the same times and turn costs, the same
    rules and the same cost policy. Free-flow costs are the same at every hour, so there is one time
    bucket, and it is part of the name of the policy.
    """
    pairs, row = np.unique(
        np.column_stack([origin.segment, origin.share, target.segment, target.share]),
        axis=0,
        return_inverse=True,
    )
    row = row.reshape(-1)
    name = hashlib.sha256(f"{network.digest}/{PROFILE_VERSION}/{cost_policy}".encode()).hexdigest()
    path = folder / f"routes-{name[:16]}.npz"
    known = np.empty((0, 4), dtype=np.int64)
    stored = Routes(*(np.zeros(size, dtype=np.int64) for size in (1, 0, 0, 0, 0)))
    if path.exists():
        with np.load(path) as file:
            known = file["pairs"]
            stored = Routes(*(file[key] for key in ("first", "edge", "lost", "begin", "end")))
    lookup = {tuple(pair): index for index, pair in enumerate(known.tolist())}
    at = np.array([lookup.get(tuple(pair), -1) for pair in pairs.tolist()], dtype=np.int64)
    missing = at < 0
    fresh = pairs[missing]
    found = search(network, Points(fresh[:, 0], fresh[:, 1]), Points(fresh[:, 2], fresh[:, 3]))
    everything = _joined(stored, found)
    at[missing] = len(known) + np.arange(len(fresh))
    if len(fresh):
        folder.mkdir(parents=True, exist_ok=True)
        # Through a file handle, or numpy would add an ending of its own to the temporary name.
        partial = path.with_suffix(".part")
        with partial.open("wb") as out:
            np.savez(
                out,
                pairs=np.vstack([known, fresh]),
                first=everything.first,
                edge=everything.edge,
                lost=everything.lost,
                begin=everything.begin,
                end=everything.end,
            )
        partial.replace(path)
    return everything.take(at[row]), {
        "requests": len(origin),
        "distinct_pairs": len(pairs),
        "from_cache": len(pairs) - len(fresh),
        "searched": len(fresh),
    }


def _joined(a: Routes, b: Routes) -> Routes:
    return Routes(
        np.r_[a.first, a.first[-1] + b.first[1:]],
        np.r_[a.edge, b.edge],
        np.r_[a.lost, b.lost],
        np.r_[a.begin, b.begin],
        np.r_[a.end, b.end],
    )
