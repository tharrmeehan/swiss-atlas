"""The quickest route between two points on the network, for one car or for millions.

Costs are whole milliseconds, so adding them up in any order gives the same sum, and two builds
choose the same route.

The search is A* over directed edges. What is left to the target is estimated with *landmarks*:
places at the edge of the network, from and to which all costs are known. That never overestimates
as long as no road is quicker than on a free day, so jams may slow roads down, but not the reverse.
"""

import os
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from heapq import heappop, heappush
from typing import Any

import numba
import numpy as np

from atlas_geo.roads.graph import RoadNetwork

# Positions on a segment are thousandths of its length.
SHARE = 1000
LANDMARKS = 16
_USED_LANDMARKS = 4
_CHUNK = 20_000
_FAR = np.int64(1) << 60
_UNKNOWN = np.int64(2**31 - 1)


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
        edge, lost = _copy(self.first[:-1][rows], first, self.edge, self.lost)
        return Routes(first, edge, lost, self.begin[rows], self.end[rows])

    def replaced(self, rows: Any, other: "Routes") -> "Routes":
        """The same routes with new ones for some rows, in order."""
        source = np.zeros(len(self.begin), np.int64)
        source[rows] = 1 + np.arange(len(rows))
        size = np.diff(self.first)
        size[rows] = np.diff(other.first)
        first = np.r_[0, np.cumsum(size)]
        edge, lost = _merge(
            source, first, self.first, self.edge, self.lost, other.first, other.edge, other.lost
        )
        begin, end = self.begin.copy(), self.end.copy()
        begin[rows], end[rows] = other.begin, other.end
        return Routes(first, edge, lost, begin, end)


@numba.njit(cache=True, parallel=True)
def _copy(start, first, edge, lost):  # type: ignore[no-untyped-def]
    edges, losses = np.empty(first[-1], edge.dtype), np.empty(first[-1], lost.dtype)
    for row in numba.prange(len(start)):
        for step in range(first[row + 1] - first[row]):
            edges[first[row] + step] = edge[start[row] + step]
            losses[first[row] + step] = lost[start[row] + step]
    return edges, losses


@numba.njit(cache=True, parallel=True)
def _merge(source, first, a, a_edge, a_lost, b, b_edge, b_lost):  # type: ignore[no-untyped-def]
    edges, losses = np.empty(first[-1], a_edge.dtype), np.empty(first[-1], a_lost.dtype)
    for row in numba.prange(len(source)):
        fresh = source[row] - 1
        for step in range(first[row + 1] - first[row]):
            if fresh >= 0:
                edges[first[row] + step] = b_edge[b[fresh] + step]
                losses[first[row] + step] = b_lost[b[fresh] + step]
            else:
                edges[first[row] + step] = a_edge[a[row] + step]
                losses[first[row] + step] = a_lost[a[row] + step]
    return edges, losses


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


# --- landmarks ------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Landmarks:
    """Costs in ms from the end of a landmark's edge to the end of every state, and back.

    `least_away` and `most_back` say the same for an edge in whichever state it is reached.
    """

    away: Any  # [state, landmark]
    back: Any
    least_away: Any  # [edge, landmark]
    most_back: Any


@numba.njit(cache=True, nogil=True)
def _spread(first, following, step, start):  # type: ignore[no-untyped-def]
    """Dijkstra from the end of one state. `step` is the cost of each transition."""
    cost = np.full(len(first) - 1, np.int64(1) << 60)
    cost[start] = 0
    heap = [(np.int64(0), np.int64(start))]
    while heap:
        reached, state = heappop(heap)
        if reached > cost[state]:
            continue
        for position in range(first[state], first[state + 1]):
            other = following[position]
            total = reached + step[position]
            if total < cost[other]:
                cost[other] = total
                heappush(heap, (total, np.int64(other)))
    return cost


def landmarks(network: RoadNetwork, count: int = LANDMARKS) -> Landmarks:
    """Places far from each other: each one is the farthest from those before it."""
    whole = network.segments.milliseconds.reshape(-1)
    states = len(network.edge)
    source = np.repeat(np.arange(states), np.diff(network.first))
    ahead = network.lost + whole[network.edge[network.following]]
    order = np.argsort(network.following, kind="stable")
    reverse_first = np.searchsorted(network.following[order], np.arange(states + 1))
    reverse, reverse_step = source[order], ahead[order]

    usable = np.flatnonzero(network.connected)
    where = network.nodes[network.head[usable]]
    chosen = [int(usable[np.argmax(np.hypot(*(where - where.mean(axis=0)).T))])]
    apart = np.full(len(usable), np.inf)
    for _ in range(1, count):
        here = network.nodes[network.head[chosen[-1]]]
        apart = np.minimum(apart, np.hypot(*(where - here).T))
        chosen.append(int(usable[np.argmax(apart)]))
    with ThreadPoolExecutor(os.cpu_count() or 1) as pool:
        away = list(pool.map(lambda s: _spread(network.first, network.following, ahead, s), chosen))
        back = list(pool.map(lambda s: _spread(reverse_first, reverse, reverse_step, s), chosen))
    edges = len(whole)
    # Restrictions give some edges more than one state. The estimate has to hold for each.
    least = [np.full(edges, _FAR) for _ in chosen]
    most = [np.zeros(edges, np.int64) for _ in chosen]
    for row in range(count):
        np.minimum.at(least[row], network.edge, away[row])
        np.maximum.at(most[row], network.edge, back[row])

    def packed(rows: list[Any]) -> Any:
        # All landmarks of one state fit in one line of the processor's cache.
        return np.ascontiguousarray(np.minimum(np.array(rows), _UNKNOWN).T.astype(np.int32))

    return Landmarks(packed(away), packed(back), packed(least), packed(most))


# --- search ---------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Delays:
    """Average wait at the end of an edge by time of day, in ms. Edges without a row never wait."""

    row: Any  # [edge], -1 without one
    bins: Any  # [row, bin]
    bin_ms: int

    @staticmethod
    def none(edges: int) -> "Delays":
        return Delays(np.full(edges, -1, np.int32), np.zeros((1, 1), np.int32), 86_400_000)


@numba.njit(cache=True, nogil=True, inline="always")
def delay_at(row, bins, bin_ms, edge, time):  # type: ignore[no-untyped-def]
    """The wait at a moment, on straight lines between the middles of the bins, in whole ms."""
    line = row[edge]
    if line < 0:
        return np.int64(0)
    last = bins.shape[1] - 1
    shifted = time - bin_ms // 2
    if shifted <= 0:
        return np.int64(bins[line, 0])
    index = shifted // bin_ms
    if index >= last:
        return np.int64(bins[line, last])
    low, high = np.int64(bins[line, index]), np.int64(bins[line, index + 1])
    return low + (high - low) * (shifted - index * bin_ms) // bin_ms


@numba.njit(cache=True, nogil=True, inline="always")
def _left(state, target, rest, marks, away, back, least, most):  # type: ignore[no-untyped-def]
    """At least this much is missing from the end of a state to a point on a segment."""
    nearest = np.int64(1) << 60
    for direction in range(2):
        if rest[direction] < 0:
            continue
        along = 2 * target + direction
        bound = np.int64(0)
        for mark in marks:
            if least[along, mark] < _UNKNOWN and away[state, mark] < _UNKNOWN:
                bound = max(bound, np.int64(least[along, mark]) - away[state, mark])
            if back[state, mark] < _UNKNOWN and most[along, mark] < _UNKNOWN:
                bound = max(bound, np.int64(back[state, mark]) - most[along, mark])
        nearest = min(nearest, max(np.int64(0), bound - rest[direction]))
    return np.int64(0) if nearest == np.int64(1) << 60 else nearest


@numba.njit(cache=True, nogil=True)
def _search(  # type: ignore[no-untyped-def]
    edge, first, following, lost, whole, allowed, away, back, least, most,
    wait_row, wait_bins, bin_ms, a, a_share, b, b_share, departure, wanted,
):  # fmt: skip
    """A* from every point of `a` to the one of `b`. An edge b counts up to the point on it."""
    far = np.int64(1) << 60
    count = len(edge)
    cost = np.full(count, far)
    before = np.full(count, np.int32(-1), np.int32)
    paused = np.zeros(count, np.int32)
    guess = np.zeros(count, np.int64)
    used = [np.int32(0) for _ in range(0)]
    waits = [np.int32(0) for _ in range(0)]
    bounds = np.zeros(len(a) + 1, np.int64)
    settled = 0
    marks = away.shape[1]
    chosen = np.zeros(wanted, np.int64)
    for row in range(len(a)):
        visited = [np.int64(0) for _ in range(0)]
        heap = [(np.int64(0), np.int64(0), np.int64(0)) for _ in range(0)]
        best = far
        last, final, final_wait = np.int64(-1), np.int64(-1), np.int64(0)
        # What is not driven of the target edge, by direction. -1 where cars may not drive.
        rest = np.zeros(2, np.int64)
        for direction in range(2):
            along = 2 * b[row] + direction
            there = b_share[row] if direction == 0 else SHARE - b_share[row]
            rest[direction] = whole[along] - whole[along] * there // SHARE
            if not allowed[along]:
                rest[direction] = -1

        # The landmarks that say most about this pair do for the whole search.
        begin_state = 2 * a[row] + (0 if allowed[2 * a[row]] else 1)
        value = np.zeros(marks, np.int64)
        for mark in range(marks):
            chosen[0] = mark
            value[mark] = _left(begin_state, b[row], rest, chosen[:1], away, back, least, most)
        for position in range(wanted):
            chosen[position] = np.argmax(value)
            value[chosen[position]] = -1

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
            guess[state] = _left(state, b[row], rest, chosen, away, back, least, most)
            visited.append(np.int64(state))
            heappush(heap, (cost[state] + guess[state], cost[state], np.int64(state)))
        while heap:
            estimate, reached, state = heappop(heap)
            if estimate >= best:
                break
            if reached > cost[state]:
                continue
            settled += 1
            leaves = reached + delay_at(
                wait_row, wait_bins, bin_ms, edge[state], departure[row] + reached
            )
            for position in range(first[state], first[state + 1]):
                other = following[position]
                along = edge[other]
                arrival = leaves + lost[position]
                if along >> 1 == b[row]:
                    total = arrival + whole[along] - rest[along & 1]
                    if total < best:
                        best, last, final = total, np.int64(state), np.int64(along)
                        final_wait = np.int64(lost[position])
                total = arrival + whole[along]
                if total < cost[other]:
                    if cost[other] == far:
                        visited.append(np.int64(other))
                        guess[other] = _left(other, b[row], rest, chosen, away, back, least, most)
                    cost[other] = total
                    before[other] = state
                    paused[other] = lost[position]
                    if total + guess[other] < best:
                        heappush(heap, (total + guess[other], total, np.int64(other)))
        if final >= 0:
            begin = len(used)
            used.append(np.int32(final))
            waits.append(np.int32(0))
            state, pause = last, final_wait
            while state >= 0:
                used.append(np.int32(edge[state]))
                waits.append(np.int32(pause))
                pause = np.int64(paused[state])
                state = np.int64(before[state])
            low, high = begin, len(used) - 1
            while low < high:
                used[low], used[high] = used[high], used[low]
                waits[low], waits[high] = waits[high], waits[low]
                low, high = low + 1, high - 1
        bounds[row + 1] = len(used)
        for state in visited:
            cost[state] = far
            before[state] = -1
    edges, pauses = np.empty(len(used), np.int32), np.empty(len(used), np.int32)
    for position in range(len(used)):
        edges[position], pauses[position] = used[position], waits[position]
    return bounds, edges, pauses, settled


def search(
    network: RoadNetwork,
    origin: Points,
    target: Points,
    marks: Landmarks | None = None,
    departure: Any = None,
    delays: Delays | None = None,
) -> Routes:
    """One route per pair. The way back is a pair of its own, because it can take other roads."""
    segments = network.segments
    whole = segments.milliseconds.reshape(-1)
    allowed = segments.allowed.reshape(-1)
    marks = marks or landmarks(network)
    delays = delays or Delays.none(len(whole))
    if departure is None:
        departure = np.zeros(len(origin), np.int64)
    # Neighbours start one after the other, which keeps the part of the network in the cache.
    order = np.lexsort((target.segment, origin.segment))
    chunks = [order[low : low + _CHUNK] for low in range(0, len(origin), _CHUNK)]

    def run(rows: Any) -> Any:
        return _search(
            network.edge, network.first, network.following, network.lost, whole, allowed,
            marks.away, marks.back, marks.least_away, marks.most_back,
            delays.row, delays.bins, delays.bin_ms,
            origin.segment[rows], origin.share[rows], target.segment[rows], target.share[rows],
            departure[rows], min(_USED_LANDMARKS, marks.away.shape[1]),
        )  # fmt: skip

    size = np.zeros(len(origin), np.int64)
    start = np.zeros(len(origin), np.int64)
    edges, losses = [], []
    total = 0
    with ThreadPoolExecutor(os.cpu_count() or 1) as pool:
        for rows, (bounds, edge, lost, _) in zip(chunks, pool.map(run, chunks), strict=True):
            size[rows], start[rows] = np.diff(bounds), total + bounds[:-1]
            edges.append(edge)
            losses.append(lost)
            total += len(edge)
    edge = np.concatenate(edges or [np.empty(0, np.int32)])
    lost = np.concatenate(losses or [np.empty(0, np.int32)])
    del edges, losses
    first = np.r_[0, np.cumsum(size)].astype(np.int64)
    edge, lost = _copy(start, first, edge, lost)
    begin, end = np.zeros(len(origin), np.int64), np.zeros(len(origin), np.int64)
    found = np.flatnonzero(size)
    start_against = edge[first[found]] & 1 == 1
    end_against = edge[first[found + 1] - 1] & 1 == 1
    begin[found] = np.where(start_against, SHARE - origin.share[found], origin.share[found])
    end[found] = np.where(end_against, SHARE - target.share[found], target.share[found])
    return Routes(first, edge, lost, begin, end)
