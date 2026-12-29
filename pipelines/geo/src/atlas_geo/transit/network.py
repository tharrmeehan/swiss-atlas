"""Path search on line networks: snapping, shortest paths and path geometry, all in LV95.

A network is any set of lines that meet at nodes. The search is generic; what may be used for which
mode, and how much each kind of line costs, is decided in `sources.py`.
"""

from collections.abc import Mapping
from dataclasses import dataclass, field
from heapq import heappop, heappush
from typing import Any

import numba
import numpy as np
import shapely
from numpy.typing import NDArray

Ints = NDArray[np.int64]
Floats = NDArray[np.float64]


@dataclass(frozen=True)
class Network:
    lines: Any
    # Node at the start and at the end of each line.
    start: Ints
    end: Ints
    length: Floats
    # Cost per metre. Only its size relative to other lines and to snapping costs matters.
    weight: Floats
    # Neighbours of node n sit at positions first[n]:first[n + 1].
    first: Ints
    neighbour: Ints
    edge: Ints
    # Official stop number → node, where the source publishes one.
    numbers: Mapping[int, int] = field(default_factory=dict)
    # Position of every node.
    nodes: Any = None
    # Networks of a lower rank are preferred. A higher one fills in where they have a gap.
    rank: int = 0


def from_nodes(
    lines: Any,
    start: Ints,
    end: Ints,
    weight: Floats,
    count: int,
    numbers: Mapping[int, int] | None = None,
    nodes: Any = None,
    rank: int = 0,
) -> Network:
    source = np.r_[start, end]
    order = np.argsort(source, kind="stable")
    return Network(
        lines=lines,
        start=start,
        end=end,
        length=shapely.length(lines),
        weight=weight,
        first=np.searchsorted(source[order], np.arange(count + 1)),
        neighbour=np.r_[end, start][order],
        edge=np.tile(np.arange(len(start)), 2)[order],
        numbers=numbers or {},
        nodes=nodes,
        rank=rank,
    )


def from_geometry(lines: Any, weight: Floats, bridge_m: float = 0.0, rank: int = 0) -> Network:
    """Connect lines whose ends coincide.

    With `bridge_m`, a loose end also gets a straight connection to the nearest separate part of the
    network within that distance, for example between two sections of a cableway in one station.
    """
    node, points = _nodes(lines)
    count = len(points)
    if bridge_m > 0:
        part = _groups(count, node[0], node[1])
        loose = np.flatnonzero(np.bincount(node.reshape(-1), minlength=count) == 1)
        end, other = shapely.STRtree(points).query(
            points[loose], predicate="dwithin", distance=bridge_m
        )
        end = loose[end]
        separate = part[end] != part[other]
        end, other = end[separate], other[separate]
        order = np.lexsort((other, shapely.distance(points[end], points[other]), end))
        _, nearest = np.unique(end[order], return_index=True)
        end, other = end[order][nearest], other[order][nearest]
        pairs = np.unique(np.sort(np.column_stack([end, other]), axis=1), axis=0)
        if len(pairs):
            ends = shapely.get_coordinates(points[pairs.reshape(-1)]).reshape(-1, 2, 2)
            lines = np.r_[lines, shapely.linestrings(ends)]
            weight = np.r_[weight, np.full(len(pairs), weight.max())]
            node = np.hstack([node, pairs.T])
    return from_nodes(lines, node[0], node[1], weight, count, nodes=points, rank=rank)


def _nodes(lines: Any) -> tuple[Ints, Any]:
    """Node of the first and last point of every line (2 x n), and the node positions."""
    ends = np.vstack(
        [shapely.get_coordinates(shapely.get_point(lines, position)) for position in (0, -1)]
    )
    unique, node = np.unique(np.round(ends * 100).astype(np.int64), axis=0, return_inverse=True)
    return node.reshape(2, -1), shapely.points(unique / 100)


def _groups(count: int, left: Ints, right: Ints) -> Ints:
    """Label connected components with consecutive numbers."""
    parent = np.arange(count)

    def root(item: int) -> int:
        while parent[item] != item:
            parent[item] = parent[parent[item]]
            item = int(parent[item])
        return item

    for a, b in zip(left, right, strict=True):
        low, high = sorted((root(int(a)), root(int(b))))
        parent[high] = low
    labels = np.array([root(item) for item in range(count)])
    return np.unique(labels, return_inverse=True)[1].reshape(-1)


@dataclass(frozen=True)
class Candidates:
    """Places on the network where a stop may lie. Stop s owns rows first[s]:first[s + 1].

    A stop without any place keeps one row with `edge` -1, so that every stop has a row.
    """

    first: Ints
    edge: Ints
    offset: Floats
    penalty: Floats
    distance: Floats


# A node with the right number but farther away than this belongs to another place. Large stations
# need some room: the stop of Bern lies 446 m from its node.
SAME_STATION_M = 500.0


def snap(
    network: Network,
    points: Any,
    numbers: Ints,
    *,
    tolerance_m: float,
    margin_m: float,
    limit: int,
    penalty_per_m: float,
) -> Candidates:
    """Nearby lines for every point, nearest first, plus the node with the same official number."""
    tree = shapely.STRtree(network.lines)
    point, edge = tree.query(points, predicate="dwithin", distance=tolerance_m)
    distance = shapely.distance(points[point], network.lines[edge])
    order = np.lexsort((edge, distance, point))
    point, edge, distance = point[order], edge[order], distance[order]
    first = np.searchsorted(point, np.arange(len(points) + 1))
    rank = np.arange(len(point)) - first[point]
    keep = (rank < limit) & (distance <= distance[first[point]] + margin_m)
    point, edge, distance = point[keep], edge[keep], distance[keep]
    offset = shapely.line_locate_point(network.lines[edge], points[point])

    exact = np.array([network.numbers.get(int(number), -1) for number in numbers], dtype=np.int64)
    connected = np.diff(network.first) > 0
    has_node = np.flatnonzero((exact >= 0) & connected[exact])
    node = exact[has_node]
    node_distance = (
        shapely.distance(points[has_node], network.nodes[node]) if len(node) else np.zeros(0)
    )
    near = node_distance <= SAME_STATION_M
    has_node, node, node_distance = has_node[near], node[near], node_distance[near]
    node_edge = network.edge[network.first[node]]
    node_offset = np.where(network.start[node_edge] == node, 0.0, network.length[node_edge])
    lost = np.setdiff1d(np.arange(len(points)), np.r_[point, has_node])

    owner = np.r_[has_node, point, lost]
    order = np.argsort(owner, kind="stable")
    nothing = np.zeros(len(lost))
    return Candidates(
        first=np.searchsorted(owner[order], np.arange(len(points) + 1)),
        edge=np.r_[node_edge, edge, np.full(len(lost), -1)][order],
        offset=np.r_[node_offset, offset, nothing][order],
        penalty=np.r_[np.zeros(len(node)), distance * penalty_per_m, nothing][order],
        distance=np.r_[node_distance, distance, nothing][order],
    )


@numba.njit(cache=True)
def _search(  # type: ignore[no-untyped-def]
    first, neighbour, edge, start, end, length, weight, source, offset, targets, limit, cost, via
):
    """Dijkstra from a place on a line until all target nodes are settled or `limit` is passed.

    `cost` and `via` are scratch arrays filled with inf; the visited nodes are returned so that the
    caller can reset exactly those.
    """
    visited = [start[source]]
    heap = [(offset * weight[source], start[source])]
    rest = (length[source] - offset) * weight[source]
    cost[start[source]] = heap[0][0]
    via[start[source]] = -1
    if rest < cost[end[source]]:
        cost[end[source]] = rest
        via[end[source]] = -1
        visited.append(end[source])
        heappush(heap, (rest, end[source]))
    waiting = set(targets)
    while heap:
        reached, node = heappop(heap)
        if reached > cost[node]:
            continue
        if reached > limit:
            break
        if node in waiting:
            waiting.remove(node)
            if not waiting:
                break
        for position in range(first[node], first[node + 1]):
            line = edge[position]
            other = neighbour[position]
            total = reached + length[line] * weight[line]
            if total < cost[other]:
                if cost[other] == np.inf:
                    visited.append(other)
                cost[other] = total
                via[other] = line
                heappush(heap, (total, other))
    return visited


@numba.njit(cache=True)
def _leg_costs(  # type: ignore[no-untyped-def]
    first, neighbour, edge, start, end, length, weight,
    origin, destination, limits, owner, line, offset, block,
):  # fmt: skip
    """Cheapest cost between all places of both stops of every leg, flattened by `block`."""
    result = np.full(block[-1], np.inf)
    cost = np.full(len(first) - 1, np.inf)
    via = np.full(len(first) - 1, -1)
    for leg in range(len(origin)):
        low, high = owner[destination[leg]], owner[destination[leg] + 1]
        if line[low] < 0:
            continue
        targets = np.unique(np.concatenate((start[line[low:high]], end[line[low:high]])))
        for a in range(owner[origin[leg]], owner[origin[leg] + 1]):
            if line[a] < 0:
                continue
            visited = _search(
                first, neighbour, edge, start, end, length, weight,
                line[a], offset[a], targets, limits[leg], cost, via,
            )  # fmt: skip
            for b in range(low, high):
                per_m = weight[line[b]]
                best = min(
                    cost[start[line[b]]] + offset[b] * per_m,
                    cost[end[line[b]]] + (length[line[b]] - offset[b]) * per_m,
                )
                if line[a] == line[b]:
                    best = min(best, abs(offset[a] - offset[b]) * per_m)
                if best <= limits[leg]:
                    row = (a - owner[origin[leg]]) * (high - low) + b - low
                    result[block[leg] + row] = best
            for node in visited:
                cost[node] = np.inf
                via[node] = -1
    return result


UNREACHABLE = 1e7


@numba.njit(cache=True)
def _best_places(  # type: ignore[no-untyped-def]
    pattern, stops, legs, owner, penalty, block, costs
):
    """Viterbi: one place per stop of every pattern, so that the whole journey costs least.

    Choosing the nearest line for each stop on its own would jump between parallel streets.
    """
    chosen = np.empty(len(stops), dtype=np.int64)
    total = np.empty(len(pattern) - 1)
    for index in range(len(pattern) - 1):
        low, high = pattern[index], pattern[index + 1]
        score = penalty[owner[stops[low]] : owner[stops[low] + 1]].copy()
        back = []
        for position in range(low + 1, high):
            here = penalty[owner[stops[position]] : owner[stops[position] + 1]]
            width = len(here)
            fresh = np.full(width, np.inf)
            origin = np.zeros(width, dtype=np.int64)
            base = block[legs[position - 1]]
            for a in range(len(score)):
                for b in range(width):
                    step = min(costs[base + a * width + b], UNREACHABLE)
                    if score[a] + step + here[b] < fresh[b]:
                        fresh[b] = score[a] + step + here[b]
                        origin[b] = a
            back.append(origin)
            score = fresh
        place = int(np.argmin(score))
        total[index] = score[place]
        for position in range(high - 1, low - 1, -1):
            chosen[position] = owner[stops[position]] + place
            if position > low:
                place = back[position - low - 1][place]
    return chosen, total


@numba.njit(cache=True)
def _trace(  # type: ignore[no-untyped-def]
    first, neighbour, edge, start, end, length, weight, a_line, a_offset, b_line, b_offset, limits
):
    """Lines used between two places, in order. Returns them flat with their first positions.

    A leg along a single line, without passing a node, has no entries.
    """
    cost = np.full(len(first) - 1, np.inf)
    via = np.full(len(first) - 1, -1)
    used = [0]
    used.pop()
    nodes = [0]
    nodes.pop()
    bounds = np.zeros(len(a_line) + 1, dtype=np.int64)
    entry = np.full(len(a_line), -1)
    for leg in range(len(a_line)):
        bounds[leg] = len(used)
        target = b_line[leg]
        targets = np.array([start[target], end[target]])
        visited = _search(
            first, neighbour, edge, start, end, length, weight,
            a_line[leg], a_offset[leg], targets, limits[leg], cost, via,
        )  # fmt: skip
        by_start = cost[start[target]] + b_offset[leg] * weight[target]
        by_end = cost[end[target]] + (length[target] - b_offset[leg]) * weight[target]
        direct = np.inf
        if a_line[leg] == target:
            direct = abs(a_offset[leg] - b_offset[leg]) * weight[target]
        if direct > min(by_start, by_end):
            node = start[target] if by_start <= by_end else end[target]
            entry[leg] = node
            path = [(via[node], node)]
            while path[-1][0] >= 0:
                line, node = path[-1]
                node = start[line] if end[line] == node else end[line]
                path.append((via[node], node))
            for position in range(len(path) - 1, -1, -1):
                line, node = path[position]
                used.append(line)
                nodes.append(node)
        for node in visited:
            cost[node] = np.inf
            via[node] = -1
    bounds[-1] = len(used)
    return bounds, np.array(used), np.array(nodes), entry


@dataclass(frozen=True)
class Routing:
    """The result for a set of patterns. `leg` rows are distinct pairs of places."""

    # Per pattern position: row of the leg that starts here, or -1.
    leg_of: Ints
    # Per pattern: number of legs without a path, and total cost.
    missing: Ints
    cost: Floats
    # Per leg: stops, straight distance is not included.
    origin: Ints
    destination: Ints
    paths: Any
    # Per stop place used: distance between the published stop and the network.
    snap_m: Floats


def route(
    network: Network,
    candidates: Candidates,
    pattern_first: Ints,
    stops: Ints,
    limits_for: Any,
) -> Routing:
    """Match patterns (flat stop rows with their first positions) to paths on the network.

    `limits_for(origin, destination)` gives the highest cost worth searching for each stop pair.
    """
    is_last = np.zeros(len(stops), dtype=np.bool_)
    is_last[pattern_first[1:] - 1] = True
    here = np.flatnonzero(~is_last)
    pairs, pair = np.unique(
        np.column_stack([stops[here], stops[here + 1]]), axis=0, return_inverse=True
    )
    pair = pair.reshape(-1)
    origin, destination = pairs[:, 0], pairs[:, 1]
    legs = np.full(len(stops), -1)
    legs[here] = pair
    sizes = np.diff(candidates.first)
    block = np.r_[0, np.cumsum(sizes[origin] * sizes[destination])]
    limits = np.asarray(limits_for(origin, destination), dtype=np.float64)
    graph = (
        network.first,
        network.neighbour,
        network.edge,
        network.start,
        network.end,
        network.length,
        network.weight,
    )
    costs = _leg_costs(
        *graph, origin, destination, limits,
        candidates.first, candidates.edge, candidates.offset, block,
    )  # fmt: skip
    chosen, total = _best_places(
        pattern_first, stops, legs, candidates.first, candidates.penalty, block, costs
    )

    a, b = chosen[here], chosen[here + 1]
    column = a - candidates.first[stops[here]], b - candidates.first[stops[here + 1]]
    found = np.isfinite(costs[block[pair] + column[0] * sizes[stops[here + 1]] + column[1]])
    places, leg = np.unique(np.column_stack([a, b])[found], axis=0, return_inverse=True)
    leg_of = np.full(len(stops), -1)
    leg_of[here[found]] = leg.reshape(-1)
    owner = np.repeat(np.arange(len(sizes)), sizes)
    from_stop, to_stop = owner[places[:, 0]], owner[places[:, 1]]
    paths = _geometry(
        network,
        candidates,
        places,
        np.asarray(limits_for(from_stop, to_stop), dtype=np.float64),
        graph,
    )
    lost = np.zeros(len(stops), dtype=np.int64)
    lost[here[~found]] = 1
    return Routing(
        leg_of=leg_of,
        missing=np.add.reduceat(lost, pattern_first[:-1]),
        cost=total,
        origin=from_stop,
        destination=to_stop,
        paths=paths,
        snap_m=candidates.distance[np.unique(places)],
    )


def _geometry(
    network: Network, candidates: Candidates, places: Ints, limits: Floats, graph: Any
) -> Any:
    """Join the used pieces of every leg into one line, oriented in the direction of travel."""
    a, b = places[:, 0], places[:, 1]
    bounds, used, nodes, entry = _trace(  # type: ignore[call-arg]
        *graph, candidates.edge[a], candidates.offset[a],
        candidates.edge[b], candidates.offset[b], limits,
    )  # fmt: skip
    coordinates = shapely.get_coordinates(network.lines)
    first = np.r_[0, np.cumsum(shapely.get_num_points(network.lines))]

    def piece(line: int, begin: float, finish: float) -> Floats:
        """Part of a line between two offsets, reversed when `begin` is the larger one."""
        points = coordinates[first[line] : first[line + 1]]
        along = np.r_[0.0, np.cumsum(np.hypot(*np.diff(points, axis=0).T))]
        low, high = min(begin, finish), max(begin, finish)
        inner = (along > low) & (along < high)
        stations = np.r_[low, along[inner], high]
        part = np.column_stack(
            [np.interp(stations, along, points[:, 0]), np.interp(stations, along, points[:, 1])]
        )
        return part if begin <= finish else part[::-1]

    parts = []
    for leg in range(len(places)):
        a_line, b_line = int(candidates.edge[a[leg]]), int(candidates.edge[b[leg]])
        a_offset, b_offset = candidates.offset[a[leg]], candidates.offset[b[leg]]
        if entry[leg] < 0:
            parts.append(piece(a_line, a_offset, b_offset))
            continue
        chain = range(bounds[leg], bounds[leg + 1])
        node = nodes[chain[0]]
        # The first entry is the node where the path leaves the starting line.
        joined = [piece(a_line, a_offset, _end_offset(network, a_line, node, a_offset))]
        for position in chain[1:]:
            line = int(used[position])
            whole = coordinates[first[line] : first[line + 1]]
            joined.append(whole if network.end[line] == nodes[position] else whole[::-1])
        node = nodes[chain[-1]]
        begin = _end_offset(network, b_line, node, b_offset)
        joined.append(piece(b_line, begin, b_offset))
        parts.append(np.vstack(joined))
    index = np.repeat(np.arange(len(parts)), [len(part) for part in parts])
    return shapely.linestrings(np.vstack(parts), indices=index) if parts else np.empty(0, object)


def _end_offset(network: Network, line: int, node: int, offset: float) -> float:
    """Offset of a line's end at `node`. A loop has the node at both ends; take the nearer one."""
    at_start, at_end = network.start[line] == node, network.end[line] == node
    length = float(network.length[line])
    if at_start and at_end:
        return 0.0 if offset * 2 <= length else length
    return 0.0 if at_start else length


# --- between nodes ------------------------------------------------------------------------------


@numba.njit(cache=True)
def _between_nodes(  # type: ignore[no-untyped-def]
    first, neighbour, edge, length, weight, origin, target, limits
):
    """Dijkstra for every pair of nodes. Returns the lines in order, flat, and their first rows."""
    cost = np.full(len(first) - 1, np.inf)
    via = np.full(len(first) - 1, -1)
    before = np.full(len(first) - 1, -1)
    used = [0]
    used.pop()
    bounds = np.zeros(len(origin) + 1, dtype=np.int64)
    found = np.zeros(len(origin), dtype=np.bool_)
    for pair in range(len(origin)):
        bounds[pair] = len(used)
        cost[origin[pair]] = 0.0
        visited = [origin[pair]]
        heap = [(0.0, origin[pair])]
        while heap:
            reached, node = heappop(heap)
            if reached > cost[node]:
                continue
            if reached > limits[pair]:
                break
            if node == target[pair]:
                found[pair] = True
                break
            for position in range(first[node], first[node + 1]):
                line = edge[position]
                other = neighbour[position]
                total = reached + length[line] * weight[line]
                if total < cost[other]:
                    if cost[other] == np.inf:
                        visited.append(other)
                    cost[other] = total
                    via[other] = line
                    before[other] = node
                    heappush(heap, (total, other))
        if found[pair]:
            begin = len(used)
            node = target[pair]
            while node != origin[pair]:
                used.append(via[node])
                node = before[node]
            used[begin:] = used[begin:][::-1]
        for node in visited:
            cost[node] = np.inf
            via[node] = -1
            before[node] = -1
    bounds[-1] = len(used)
    return bounds, np.array(used, dtype=np.int64), found


@dataclass(frozen=True)
class NodePaths:
    """Cheapest ways between pairs of nodes. Pair p uses `lines[first[p]:first[p + 1]]`."""

    first: Ints
    lines: Ints
    # False where the target lies in another part of the network or beyond the limit.
    found: NDArray[np.bool_]


def between_nodes(network: Network, origin: Ints, target: Ints, limits: Floats) -> NodePaths:
    """Of two ways with the same cost, the one found first in the order of the lines is taken."""
    return NodePaths(
        *_between_nodes(
            network.first,
            network.neighbour,
            network.edge,
            network.length,
            network.weight,
            np.asarray(origin, dtype=np.int64),
            np.asarray(target, dtype=np.int64),
            np.asarray(limits, dtype=np.float64),
        )
    )


def parts(network: Network) -> Ints:
    """Label of the connected part each node belongs to."""
    return _groups(len(network.first) - 1, network.start, network.end)
