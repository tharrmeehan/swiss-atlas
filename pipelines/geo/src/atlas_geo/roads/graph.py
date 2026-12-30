"""The driving network of a region: directed edges, and which edge may follow which.

A *segment* is a piece of one OpenStreetMap way between two places where something can happen: a
junction, a signal, a barrier or the end of the way. A *directed edge* is a segment in one of its
directions. Its number is twice the one of the segment, plus 1 against the drawing. Roads that cross
without a common node, such as a bridge and the road below it, never meet.

Turn bans that reach over one or more connecting ways cannot be expressed as pairs of edges. Edges
on such a way therefore exist once more, as a *state* that remembers where the car came from.
"""

import hashlib
from collections import Counter, defaultdict
from collections.abc import Iterator, Mapping
from dataclasses import dataclass, fields
from itertools import pairwise
from typing import Any

import geopandas as gpd
import numba
import numpy as np
import shapely
from pyproj import Transformer

from atlas_geo.adapters.osm import Restriction, RoadData, Way
from atlas_geo.geometry import LV95, WGS84
from atlas_geo.roads import profile
from atlas_geo.roads.config import Assumptions

# The direction at the end of an edge is measured over this distance, not over its last centimetres.
_HEADING_M = 12.0


@dataclass(frozen=True)
class Segments:
    """One row per segment. `first` and `last` are positions among the nodes of the way."""

    way: Any
    first: Any
    last: Any
    kind: Any
    name: list[str | None]
    ref: list[str | None]
    tunnel: Any
    bridge: Any
    lines: Any
    length: Any
    # Per direction [segment, 2]: allowed, mapped limit or -1, lanes, and ms on a free road.
    allowed: Any
    limit: Any
    lanes: Any
    milliseconds: Any

    def __len__(self) -> int:
        return len(self.way)

    def key(self, edge: int) -> str:
        """Names a directed edge in one snapshot: way, then the positions it runs between.

        Parallel edges belong to other ways or other positions, so two edges never share a key.
        """
        row, against = divmod(int(edge), 2)
        ends = (int(self.first[row]), int(self.last[row]))
        start, end = reversed(ends) if against else ends
        return f"{self.way[row]}/{start}-{end}"


@dataclass(frozen=True)
class RoadNetwork:
    segments: Segments
    # Node at the start and at the end of every directed edge, and the position of the nodes.
    tail: Any
    head: Any
    nodes: Any
    # State → directed edge. The edges themselves come first, two per segment.
    edge: Any
    # States that may follow state s are rows first[s]:first[s + 1], with the milliseconds lost.
    first: Any
    following: Any
    lost: Any
    # Directed edges from which every other one of them can be reached.
    connected: Any
    # Directed edges with a traffic signal at their end.
    signal: Any
    # Changes whenever a route could.
    digest: str
    counts: dict[str, Any]


def build(data: RoadData, assumptions: Assumptions) -> RoadNetwork:
    reasons = {way.id: profile.refusal(way.tags) for way in data.ways}
    ways = [way for way in data.ways if not reasons[way.id]]
    if not ways:
        raise ValueError("the extract has no road a car may use")
    ids = np.fromiter(data.position, np.int64, len(data.position))
    degrees = np.array(list(data.position.values()))
    east, north = Transformer.from_crs(WGS84, LV95, always_xy=True).transform(*degrees.T)
    row = {int(node): index for index, node in enumerate(ids)}
    place = np.column_stack([east, north])

    segments, ends, signal, blocked = _segments(ways, data, row, place, assumptions)
    segments, ends, signal = _neighbours_together(segments, ends, signal)
    count = len(segments)
    unique, node = np.unique(ends, return_inverse=True)
    node = node.reshape(-1, 2)
    # Negative numbers are the two sides of a barrier. They lie at the end of their segment.
    nodes = np.empty((len(unique), 2))
    nodes[node[:, 0]] = shapely.get_coordinates(shapely.get_point(segments.lines, 0))
    nodes[node[:, 1]] = shapely.get_coordinates(shapely.get_point(segments.lines, -1))
    tail, head = node.reshape(-1), node[:, ::-1].reshape(-1)

    number = {int(osm): index for index, osm in enumerate(unique)}
    passes = {way.id: way.nodes for way in data.ways}
    bans, rules = _rules(data.restrictions, segments, tail, head, number, passes)
    edge, first, following, lost = _turns(segments, tail, head, signal, bans, assumptions)
    connected = _connected(edge, first, following, count * 2, segments)

    excluded: defaultdict[str, float] = defaultdict(float)
    for way in data.ways:
        if reasons[way.id]:
            points = place[[row[node] for node in way.nodes]]
            excluded[reasons[way.id]] += float(np.hypot(*np.diff(points, axis=0).T).sum())
    usable = segments.allowed.reshape(-1)
    length = np.repeat(segments.length, 2)
    digest = hashlib.sha256()
    for part in (segments.way, segments.first, segments.last, segments.milliseconds):
        digest.update(np.asarray(part, dtype=np.int64).tobytes())
    for part in (edge, first, following, lost):
        digest.update(np.asarray(part, dtype=np.int64).tobytes())
    return RoadNetwork(
        segments=segments,
        tail=tail,
        head=head,
        nodes=nodes,
        edge=edge,
        first=first,
        following=following,
        lost=lost,
        connected=connected,
        signal=signal > 0,
        digest=digest.hexdigest(),
        counts={
            "ways": len(ways),
            "segments": count,
            "nodes": len(nodes),
            "directed_edges": int(usable.sum()),
            "states": len(edge),
            "transitions": len(following),
            "length_km": round(float(segments.length.sum()) / 1000, 1),
            "one_way_segments": int((~segments.allowed.all(axis=1)).sum()),
            "connected_share": round(float(length[connected].sum() / length[usable].sum()), 4),
            "limit_share": round(
                float(length[usable & (segments.limit.reshape(-1) >= 0)].sum())
                / float(length[usable].sum()),
                4,
            ),
            "excluded_km": {
                reason: round(length / 1000, 1) for reason, length in sorted(excluded.items())
            },
            "blocking_points": blocked,
            "turn_rules": rules,
        },
    )


# --- pieces of road -----------------------------------------------------------------------------


def _segments(
    ways: list[Way],
    data: RoadData,
    row: Mapping[int, int],
    place: Any,
    assumptions: Assumptions,
) -> tuple[Segments, Any, Any, int]:
    """Cut the ways. Also returns the nodes at both ends, what a signal costs at the end of every
    directed edge, and the number of closed barriers."""
    used: Counter[int] = Counter()
    for way in ways:
        used.update(way.nodes)
        # The ends of a way always cut it.
        used.update((way.nodes[0], way.nodes[-1]))
    blocked = {node for node, tags in data.points.items() if node in used and profile.blocks(tags)}
    signal = {
        node: stops
        for node, tags in data.points.items()
        if node in used and any(stops := profile.signals(tags))
    }

    ends, lost, lines = [], [], []
    table: defaultdict[str, list[Any]] = defaultdict(list)
    sides = 0
    wait = round(assumptions.signal_s * 1000)
    for way in ways:
        tags, nodes = way.tags, way.nodes
        kind = profile.KINDS[tags["highway"]]
        allowed = profile.directions(tags)
        limits = [profile.limit(tags, direction) for direction in ("forward", "backward")]
        speeds = [profile.speed(kind, limited, assumptions) for limited in limits]
        cuts = [
            position
            for position, node in enumerate(nodes)
            if used[node] > 1 or node in blocked or node in signal
        ]
        for low, high in pairwise(cuts):
            points = place[[row[node] for node in nodes[low : high + 1]]]
            length = float(np.hypot(*np.diff(points, axis=0).T).sum())
            if length < 0.01:
                # Two nodes on one spot. Joining them would need a rule nobody has mapped.
                points = points + np.linspace(0, 0.01, len(points))[:, None]
                length = float(np.hypot(*np.diff(points, axis=0).T).sum())
            pair = []
            for node in (nodes[low], nodes[high]):
                if node in blocked:
                    # Each side of a barrier is an end of its own, so nothing connects them.
                    sides += 1
                    pair.append(-sides)
                else:
                    pair.append(node)
            ends.append(pair)
            lines.append(shapely.linestrings(points))
            forward = signal.get(nodes[high], (False, False))[0]
            backward = signal.get(nodes[low], (False, False))[1]
            lost += [wait if forward else 0, wait if backward else 0]
            table["way"].append(way.id)
            table["first"].append(low)
            table["last"].append(high)
            table["kind"].append(profile.KIND_ORDER.index(kind))
            table["name"].append(tags.get("name"))
            table["ref"].append(tags.get("ref"))
            table["tunnel"].append(tags.get("tunnel", "no") not in ("no", "building_passage"))
            table["bridge"].append(tags.get("bridge", "no") != "no")
            table["length"].append(length)
            table["allowed"].append(allowed)
            table["limit"].append([-1 if limited is None else limited for limited in limits])
            table["lanes"].append(profile.lanes(tags, kind, allowed))
            table["ms"].append([max(1, round(length * 3600 / speed)) for speed in speeds])
    segments = Segments(
        way=np.array(table["way"], dtype=np.int64),
        first=np.array(table["first"], dtype=np.int64),
        last=np.array(table["last"], dtype=np.int64),
        kind=np.array(table["kind"], dtype=np.int64),
        name=table["name"],
        ref=table["ref"],
        tunnel=np.array(table["tunnel"], dtype=np.bool_),
        bridge=np.array(table["bridge"], dtype=np.bool_),
        lines=np.array(lines, dtype=object),
        length=np.array(table["length"]),
        allowed=np.array(table["allowed"], dtype=np.bool_),
        limit=np.array(table["limit"], dtype=np.int64),
        lanes=np.array(table["lanes"], dtype=np.int64),
        milliseconds=np.array(table["ms"], dtype=np.int64),
    )
    return segments, np.array(ends), np.array(lost, dtype=np.int64), len(blocked)


def _neighbours_together(segments: Segments, ends: Any, signal: Any) -> tuple[Segments, Any, Any]:
    """Number the segments along a curve that fills the plane.

    A search then finds the roads around it next to each other in memory, and files compress better.
    """
    middle = shapely.line_interpolate_point(segments.lines, 0.5, normalized=True)
    along = gpd.GeoSeries(middle, crs=LV95).hilbert_distance().to_numpy()
    order = np.lexsort((segments.first, segments.way, along))

    def sorted_(value: Any) -> Any:
        return [value[row] for row in order] if isinstance(value, list) else value[order]

    table = {field.name: sorted_(getattr(segments, field.name)) for field in fields(segments)}
    return Segments(**table), ends[order], signal.reshape(-1, 2)[order].reshape(-1)


# --- turns ----------------------------------------------------------------------------------------


@dataclass(frozen=True)
class _Rule:
    """After `origin` and the edges `via`, `target` is banned, or the only one allowed.

    A target of -1 is a road no car may use. If it is the only one allowed, no way is left.
    """

    via: tuple[int, ...]
    target: int
    only: bool


def _kind(tags: Mapping[str, str]) -> str | None:
    """The restriction as it applies to cars, for example `no_left_turn`. None if it does not.

    A rule that only holds at times is taken as permanent. That leaves the movements that are
    allowed at every hour.
    """
    excepted = {value.strip() for value in tags.get("except", "").split(";")}
    if excepted & {"motorcar", "motor_vehicle", "vehicle"}:
        return None
    for key in ("restriction:motorcar", "restriction:motor_vehicle", "restriction"):
        value = tags.get(key) or tags.get(f"{key}:conditional", "").split("@")[0].strip()
        if value:
            return value
    return None


def _rules(
    restrictions: list[Restriction],
    segments: Segments,
    tail: Any,
    head: Any,
    number: dict[int, int],
    passes: Mapping[int, tuple[int, ...]],
) -> tuple[dict[int, list[_Rule]], dict[str, int]]:
    """Restrictions by the directed edge they start from, and what became of each relation."""
    usable = np.flatnonzero(segments.allowed.reshape(-1))
    of_way = defaultdict(list)
    for edge in usable:
        of_way[int(segments.way[edge >> 1])].append(int(edge))
    bans: dict[int, list[_Rule]] = defaultdict(list)
    outcome: Counter[str] = Counter()
    for relation in restrictions:
        kind = _kind(relation.tags)
        if kind is None:
            outcome["not_for_cars"] += 1
            continue
        if not relation.origin or not relation.target or not kind.startswith(("no_", "only_")):
            outcome["incomplete"] += 1
            continue
        found = list(_applications(relation, kind, of_way, tail, head, number, passes))
        for origin, rule in found:
            bans[origin].append(rule)
        # Most of these repeat what one-way streets and closed roads rule out already.
        outcome["applied" if found else "without_effect"] += 1
        if found and (":conditional" in " ".join(relation.tags) or "hour_on" in relation.tags):
            outcome["taken_as_permanent"] += 1
        if found and relation.via_ways:
            outcome["over_a_connecting_way"] += 1
    return bans, dict(sorted(outcome.items()))


def _applications(
    relation: Restriction,
    kind: str,
    of_way: Mapping[int, list[int]],
    tail: Any,
    head: Any,
    number: Mapping[int, int],
    passes: Mapping[int, tuple[int, ...]],
) -> Iterator[tuple[int, _Rule]]:
    only = kind.startswith("only_")
    turning_back = kind.endswith("u_turn")
    inner = [edge for way in relation.via_ways for edge in of_way.get(way, ())]
    # Whether the source knows the road a mandatory turn leads to, and it starts at the junction.
    leads_on = any(
        node in passes.get(way, ()) for way in relation.target for node in relation.via_nodes
    )
    for origin_way in relation.origin:
        for origin in of_way.get(origin_way, ()):
            via: tuple[int, ...] = ()
            if relation.via_ways:
                found = _connection(origin, inner, relation.target, of_way, tail, head)
                if found is None:
                    continue
                via = found
            elif not any(number.get(node) == head[origin] for node in relation.via_nodes):
                continue
            last = via[-1] if via else origin
            applied = False
            for target_way in relation.target:
                for target in of_way.get(target_way, ()):
                    if tail[target] != head[last]:
                        continue
                    back = target == last ^ 1
                    # A way that runs through the junction offers two edges. Only a ban on turning
                    # back means the one the car came from.
                    if target_way == origin_way and not via and back != turning_back:
                        continue
                    applied = True
                    yield origin, _Rule(via, target, only)
            if only and leads_on and not applied:
                yield origin, _Rule((), -1, only)


def _connection(
    origin: int,
    inner: list[int],
    targets: tuple[int, ...],
    of_way: Mapping[int, list[int]],
    tail: Any,
    head: Any,
) -> tuple[int, ...] | None:
    """Edges of the connecting ways between the end of `origin` and the start of a target."""
    goals = {int(tail[edge]) for way in targets for edge in of_way.get(way, ())}
    paths: list[tuple[int, ...]] = [
        (edge,) for edge in inner if tail[edge] == head[origin] and edge != origin ^ 1
    ]
    seen = {edge for (edge,) in paths}
    while paths:
        path = paths.pop(0)
        if int(head[path[-1]]) in goals:
            return path
        for edge in inner:
            if tail[edge] == head[path[-1]] and edge != path[-1] ^ 1 and edge not in seen:
                seen.add(edge)
                paths.append((*path, edge))
    return None


def _turns(
    segments: Segments,
    tail: Any,
    head: Any,
    signal: Any,
    bans: Mapping[int, list[_Rule]],
    assumptions: Assumptions,
) -> tuple[Any, Any, Any, Any]:
    """Every allowed step from one state to the next, with the time it costs."""
    usable = segments.allowed.reshape(-1)
    leaving = defaultdict(list)
    for edge in np.flatnonzero(usable).tolist():
        leaving[int(tail[edge])].append(int(edge))
    # Roads that meet at a node, whatever their direction. Two make a bend, not a junction.
    arms = np.bincount(
        np.r_[tail[0::2], head[0::2]], minlength=int(max(tail.max(), head.max())) + 1
    )
    leave, arrive = _headings(segments.lines)
    back = round(assumptions.turning_back_s * 1000)

    # A state is an edge with the rules that are waiting for the next steps: (rule, position).
    Active = frozenset[tuple[int, int]]
    rules: list[_Rule] = []
    direct: dict[int, list[_Rule]] = {}
    delayed: dict[int, list[int]] = {}
    for origin, entries in bans.items():
        direct[origin] = [rule for rule in entries if not rule.via]
        delayed[origin] = []
        for rule in entries:
            if rule.via:
                delayed[origin].append(len(rules))
                rules.append(rule)

    states: list[tuple[int, Active]] = [(edge, frozenset()) for edge in range(len(usable))]
    number = {state: row for row, state in enumerate(states)}
    first: list[int] = [0]
    following: list[int] = []
    lost: list[int] = []
    row = 0
    while row < len(states):
        edge, active = states[row]
        row += 1
        if not usable[edge]:
            first.append(len(following))
            continue
        node = int(head[edge])
        only = {rule.target for rule in direct.get(edge, ()) if rule.only}
        banned = {rule.target for rule in direct.get(edge, ()) if not rule.only}
        for index, position in active:
            rule = rules[index]
            if position == len(rule.via) - 1:
                (only if rule.only else banned).add(rule.target)
            elif rule.only:
                only.add(rule.via[position + 1])
        # A mandatory way over other roads begins at the first junction, not at the last one.
        only |= {rules[index].via[0] for index in delayed.get(edge, ()) if rules[index].only}
        for follower in leaving[node]:
            turning_back = follower == edge ^ 1
            if turning_back and arms[node] > 1:
                continue
            if follower in banned or (only and follower not in only):
                continue
            waiting = {
                (index, 0) for index in delayed.get(edge, ()) if rules[index].via[0] == follower
            }
            for index, position in active:
                via = rules[index].via
                if position + 1 < len(via) and via[position + 1] == follower:
                    waiting.add((index, position + 1))
            state = (follower, frozenset(waiting))
            if state not in number:
                number[state] = len(states)
                states.append(state)
            following.append(number[state])
            cost = int(signal[edge])
            if turning_back:
                cost += back
            elif arms[node] > 2:
                turn = profile.turn_seconds(arrive[edge], leave[follower], assumptions)
                cost += round(turn * 1000)
            lost.append(cost)
        first.append(len(following))
    return (
        np.array([edge for edge, _ in states], dtype=np.int64),
        np.array(first, dtype=np.int64),
        np.array(following, dtype=np.int64),
        np.array(lost, dtype=np.int64),
    )


def _headings(lines: Any) -> tuple[Any, Any]:
    """Heading in degrees when leaving along each directed edge, and when arriving at its end."""
    length = shapely.length(lines)
    reach = np.minimum(_HEADING_M, length)

    def heading(start: Any, end: Any) -> Any:
        a, b = shapely.get_coordinates(start), shapely.get_coordinates(end)
        return np.degrees(np.arctan2(b[:, 0] - a[:, 0], b[:, 1] - a[:, 1])) % 360

    begin, finish = shapely.get_point(lines, 0), shapely.get_point(lines, -1)
    early = shapely.line_interpolate_point(lines, reach)
    late = shapely.line_interpolate_point(lines, length - reach)
    leave = np.column_stack([heading(begin, early), heading(finish, late)]).reshape(-1)
    arrive = np.column_stack([heading(late, finish), heading(early, begin)]).reshape(-1)
    return leave, arrive


# --- connection -----------------------------------------------------------------------------------


@numba.njit(cache=True)
def _reach(first, following, start):  # type: ignore[no-untyped-def]
    seen = np.zeros(len(first) - 1, dtype=np.bool_)
    seen[start] = True
    stack = [start]
    while stack:
        state = stack.pop()
        for position in range(first[state], first[state + 1]):
            other = following[position]
            if not seen[other]:
                seen[other] = True
                stack.append(other)
    return seen


def _connected(edge: Any, first: Any, following: Any, edges: int, segments: Segments) -> Any:
    """The part of the network in which every place can be reached from every other, and left again.

    It is found from the longest segment of the highest kind present. If that is a poor choice the
    share of connected roads is small, which stops the build.
    """
    states = np.arange(len(edge))
    source = np.repeat(states, np.diff(first))
    order = np.argsort(following, kind="stable")
    reverse_first = np.searchsorted(following[order], np.arange(len(edge) + 1))
    # Motorways leave the extract, so ordinary main roads are the better start.
    usable = segments.allowed.any(axis=1)
    ordinary = usable & (segments.kind >= profile.KIND_ORDER.index("primary"))
    pool = np.flatnonzero(ordinary if ordinary.any() else usable)
    best = pool[np.lexsort((pool, -segments.length[pool], segments.kind[pool]))]
    result = np.zeros(edges, dtype=np.bool_)
    for candidate in best[:20]:
        start = int(candidate) * 2 + (0 if segments.allowed[candidate, 0] else 1)
        both = _reach(first, following, start) & _reach(reverse_first, source[order], start)
        reached = np.zeros(edges, dtype=np.bool_)
        reached[edge[both]] = True
        if reached.sum() > result.sum():
            result = reached
    return result
