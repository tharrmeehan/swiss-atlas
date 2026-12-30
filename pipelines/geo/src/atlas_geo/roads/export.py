"""Writes the simulated day. The reader is `apps/web/src/features/roads/data`.

- `network.bin`: roads, their shapes, and which road usually follows which.
- `cars-HH.bin`: every drive that is under way in an hour, with its route.
- `delays.bin`: how long the average car waits at the end of a road, by time of day.
- `use-HH.bin`: how many cars enter each direction of a road in an hour.

A route of a hundred roads takes about five bytes. Nearly always, a car goes on where most cars go
on, so only the junctions where it does not are written down.
"""

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import geopandas as gpd
import numba
import numpy as np
import shapely

from atlas_geo.columns import Columns, add_lines
from atlas_geo.geometry import LV95
from atlas_geo.roads import profile
from atlas_geo.roads.graph import Segments
from atlas_geo.roads.search import Delays, Routes

SCHEMA_VERSION = "2.0"
NETWORK, DELAYS = "network.bin", "delays.bin"
# About ten centimetres, as for walks.
DEGREE = 1_000_000
_SIMPLIFY_M = 0.8
# Steps between two points have to fit in 16 bits.
_LONGEST_STEP_M = 2000.0
HOUR_MS = 3_600_000
DELAY_UNIT_MS = 100
# Ends a route in the list of turns. A run of this many usual turns goes on in the next entry.
END, LONGEST_RUN = 255, 250

# First zoom level of each kind of road in the tiles.
MIN_ZOOM, MAX_ZOOM = 6, 13
_ZOOM = {"motorway": 6, "expressway": 6, "primary": 7, "ramp": 8, "secondary": 8, "tertiary": 9}


@dataclass(frozen=True)
class Numbering:
    """Published number of a segment ↔ its row in the network. Roads with cars come first."""

    rows: Any
    number: Any
    used: int

    def edges(self, edge: Any) -> Any:
        return self.number[edge >> 1] * 2 + (edge & 1)


@dataclass(frozen=True)
class Turns:
    """What follows an edge, by how often it does. Edge e owns the rows first[e]:first[e + 1]."""

    first: Any
    following: Any
    lost: Any


def number(segments: Segments, inside: Any, entries: Any) -> Numbering:
    """Everything a car may use inside the country, and what the routes use beyond it."""
    used = entries.reshape(len(segments), -1).any(axis=1)
    kept = np.flatnonzero(used | (inside & segments.allowed.any(axis=1)))
    # The network is numbered along a curve already, so neighbours stay neighbours.
    rows = np.r_[kept[used[kept]], kept[~used[kept]]]
    numbers = np.full(len(segments), -1)
    numbers[rows] = np.arange(len(rows))
    return Numbering(rows, numbers, int(used.sum()))


def layer(segments: Segments, numbering: Numbering) -> gpd.GeoDataFrame:
    """The same roads as a map layer. The number of a feature is the one of its segment."""
    rows = numbering.rows
    return gpd.GeoDataFrame(
        {
            "kind": [profile.KIND_ORDER[code] for code in segments.kind[rows]],
            # In which direction of the line cars may drive.
            "direction": np.select(
                [segments.allowed[rows].all(axis=1), segments.allowed[rows, 0]],
                ["both", "forward"],
                "backward",
            ),
        },
        geometry=segments.lines[rows],
        crs=LV95,
    )


def first_zoom(row: Any) -> int:
    return _ZOOM.get(row.kind, 11)


# --- routes ---------------------------------------------------------------------------------------


@numba.njit(cache=True)
def _count_turns(first, edge, lost, slot_first, slot_next, count, wait):  # type: ignore[no-untyped-def]
    """Fill the slots of every edge with what follows it and how often. False if they are few."""
    for route in range(len(first) - 1):
        for row in range(first[route], first[route + 1] - 1):
            here, after = edge[row], edge[row + 1]
            for slot in range(slot_first[here], slot_first[here + 1]):
                if slot_next[slot] == after or slot_next[slot] < 0:
                    slot_next[slot] = after
                    wait[slot] = lost[row]
                    count[slot] += 1
                    break
            else:
                return False
    return True


def turns(routes: Routes, edges: int, choices: Any) -> Turns:
    """`choices` is the largest number of roads that can follow each edge."""
    slots = np.r_[0, np.cumsum(choices)].astype(np.int64)
    following = np.full(slots[-1], -1, np.int64)
    count, wait = np.zeros(slots[-1], np.int64), np.zeros(slots[-1], np.int64)
    if not _count_turns(routes.first, routes.edge, routes.lost, slots, following, count, wait):
        raise ValueError("a route turns where the network has no turn")
    owner = np.repeat(np.arange(edges), choices)
    order = np.lexsort((following, -count, owner))
    order = order[count[order] > 0]
    first = np.searchsorted(owner[order], np.arange(edges + 1))
    return Turns(first.astype(np.int64), following[order], wait[order])


@numba.njit(cache=True)
def _code(rows, first, edge, turn_first, turn_next):  # type: ignore[no-untyped-def]
    out = [np.uint8(0) for _ in range(0)]
    for route in rows:
        run = 0
        for row in range(first[route], first[route + 1] - 1):
            here, after = edge[row], edge[row + 1]
            rank = 0
            while turn_next[turn_first[here] + rank] != after:
                rank += 1
            if rank == 0 and run < LONGEST_RUN:
                run += 1
                continue
            out.append(np.uint8(run))
            out.append(np.uint8(rank))
            run = 0
        out.append(np.uint8(run))
        out.append(np.uint8(END))
    result = np.empty(len(out), np.uint8)
    for index in range(len(out)):
        result[index] = out[index]
    return result


def write_cars(
    routes: Routes,
    order: Turns,
    numbering: Numbering,
    person: Any,
    trip: Any,
    start: Any,
    arrival: Any,
    header: dict[str, Any],
    target: Path,
) -> list[tuple[str, int, int]]:
    """One file per hour: name, hour and number of drives. A drive is in every hour it touches."""
    written = []
    for hour in range(24):
        rows = np.flatnonzero((start < (hour + 1) * HOUR_MS) & (arrival > hour * HOUR_MS))
        if not len(rows):
            continue
        first_edge = numbering.edges(routes.edge[routes.first[rows]])
        columns = Columns()
        columns.add("person", person[rows], np.uint32, delta=True)
        columns.add("trip", trip[rows], np.uint8)
        columns.add("startMinute", start[rows] // 60_000, np.uint16)
        columns.add("startSecond", start[rows] // 1000 % 60, np.uint8)
        columns.add("firstEdge", first_edge, np.int32, delta=True)
        columns.add("begin", routes.begin[rows], np.uint16)
        columns.add("end", routes.end[rows], np.uint16)
        columns.add(
            "turns",
            _code(rows, routes.first, routes.edge, order.first, order.following),
            np.uint8,
        )
        name = f"cars-{hour:02d}.bin"
        columns.write(target / name, {"schemaVersion": SCHEMA_VERSION, **header, "hour": hour})
        written.append((name, hour, len(rows)))
    return written


# --- roads ----------------------------------------------------------------------------------------


def write_network(
    segments: Segments,
    numbering: Numbering,
    order: Turns,
    capacity: Any,
    header: dict[str, Any],
    target: Path,
) -> None:
    rows = numbering.rows
    texts = [
        text for row in rows.tolist() for text in (segments.name[row], segments.ref[row]) if text
    ]
    # 0 stands for "not in the source".
    code = {text: index + 1 for index, text in enumerate(sorted(set(texts)))}
    columns = Columns()
    columns.add("segmentWay", segments.way[rows], np.uint32)
    columns.add("segmentFirst", segments.first[rows], np.uint16)
    columns.add("segmentLast", segments.last[rows], np.uint16)
    columns.add("segmentKind", segments.kind[rows], np.uint8)
    for name, values in (("segmentName", segments.name), ("segmentRef", segments.ref)):
        columns.add(name, [code.get(values[row] or "", 0) for row in rows.tolist()], np.uint32)
    columns.add("segmentFlags", segments.tunnel[rows] + 2 * segments.bridge[rows], np.uint8)
    columns.add("segmentDecimetres", np.round(segments.length[rows] * 10), np.uint32)
    for direction, name in enumerate(("Forward", "Backward")):
        allowed = segments.allowed[rows, direction]
        limit = segments.limit[rows, direction]
        # 0 stands for "no limit in the source" and "not allowed".
        columns.add(f"limit{name}", np.where(allowed & (limit > 0), limit, 0), np.uint8)
        columns.add(
            f"time{name}", np.where(allowed, segments.milliseconds[rows, direction], 0), np.uint32
        )
        columns.add(
            f"capacity{name}", np.where(allowed, capacity[rows * 2 + direction], 0), np.uint16
        )
    lines = shapely.simplify(segments.lines[rows[: numbering.used]], _SIMPLIFY_M)
    add_lines(columns, "line", shapely.segmentize(lines, _LONGEST_STEP_M), None, DEGREE)

    edges = (rows[: numbering.used, None] * 2 + np.arange(2)).reshape(-1)
    size = np.diff(order.first)[edges]
    begin = np.r_[0, np.cumsum(size)]
    source = np.repeat(order.first[:-1][edges] - begin[:-1], size) + np.arange(begin[-1])
    following = numbering.edges(order.following[source])
    columns.add("turnCount", size, np.uint8)
    # Relative to the edge it follows, because roads that meet have similar numbers.
    here = np.repeat(np.arange(len(edges)), size)
    columns.add("turnStep", following - here, np.int32)
    columns.add("turnLost", order.lost[source], np.uint16)
    columns.write(target, {"schemaVersion": SCHEMA_VERSION, **header, "texts": list(code)})


def write_delays(delays: Delays, numbering: Numbering, header: dict[str, Any], target: Path) -> int:
    edges = np.flatnonzero((delays.row >= 0) & (numbering.number.repeat(2) >= 0))
    numbers = numbering.edges(edges)
    order = np.argsort(numbers)
    bins = delays.bins[delays.row[edges[order]]]
    columns = Columns()
    columns.add("edge", numbers[order], np.uint32, delta=True)
    columns.add("wait", (bins // DELAY_UNIT_MS).reshape(-1), np.uint16)
    columns.write(
        target,
        {
            "schemaVersion": SCHEMA_VERSION,
            **header,
            "binMs": delays.bin_ms,
            "bins": bins.shape[1],
            "unitMs": DELAY_UNIT_MS,
        },
    )
    return len(edges)


def write_use(
    entries: Any, numbering: Numbering, header: dict[str, Any], target: Path
) -> list[tuple[str, int]]:
    """Cars per hour and directed edge. Where an edge is missing, nobody came."""
    edges = (numbering.rows[: numbering.used, None] * 2 + np.arange(2)).reshape(-1)
    written = []
    for hour in range(24):
        cars = entries[edges, hour * 4 : hour * 4 + 4].sum(axis=1)
        busy = np.flatnonzero(cars)
        if not len(busy):
            continue
        columns = Columns()
        columns.add("edge", busy, np.uint32, delta=True)
        columns.add("cars", cars[busy], np.uint16)
        name = f"use-{hour:02d}.bin"
        columns.write(target / name, {"schemaVersion": SCHEMA_VERSION, **header, "hour": hour})
        written.append((name, hour))
    return written


def inside(segments: Segments, area: Any) -> Any:
    """Segments whose middle lies in an area."""
    middle = shapely.line_interpolate_point(segments.lines, 0.5, normalized=True)
    shapely.prepare(area)
    return shapely.contains(area, middle)


def choices(edge: Any, first: Any, edges: int) -> Any:
    """How many roads can follow each edge, whichever restrictions apply."""
    return np.bincount(edge, np.diff(first), edges).astype(np.int64)
