"""Writes the drives of the region. The reader is `apps/web/src/features/roads/data`.

`roads.bin` describes roads, trips and cars. The routes lie in files by time of day, and a journey
is in every file whose hours it touches. Who drives, and when by the plan, stays in
`population.bin`.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import shapely

from atlas_geo.columns import Columns, add_lines
from atlas_geo.geometry import LV95
from atlas_geo.roads import profile
from atlas_geo.roads.config import DRIVING
from atlas_geo.roads.graph import Segments
from atlas_geo.roads.queue import Run
from atlas_geo.roads.tours import MINUTE_MS, Plan

SCHEMA_VERSION = "1.0"
FILE = "roads.bin"
# About ten centimetres, as for walks.
DEGREE = 1_000_000
_SIMPLIFY_M = 0.3
SHARD_MINUTES = 120
_DAY_MINUTES = 1440

# First zoom level of each kind of road in the tiles.
MIN_ZOOM, MAX_ZOOM = 8, 13
_ZOOM = {"motorway": 8, "expressway": 8, "primary": 8, "ramp": 9, "secondary": 9, "tertiary": 10}


@dataclass(frozen=True)
class Numbering:
    """Published number of a segment ↔ its row in the network. Roads with traffic come first."""

    rows: Any
    number: Any
    used: int

    def edges(self, edge: Any) -> Any:
        return self.number[edge >> 1] * 2 + (edge & 1)


def number(segments: Segments, inside: Any, plan: Plan) -> Numbering:
    """Everything a car may use inside the region, and what the routes use beyond it."""
    used = np.zeros(len(segments), dtype=np.bool_)
    used[plan.routes.edge >> 1] = True
    kept = np.flatnonzero(used | (inside & segments.allowed.any(axis=1)))
    # Neighbours on the map become neighbours in the file, which compresses well.
    along = gpd.GeoSeries(segments.lines[kept], crs=LV95).hilbert_distance().to_numpy()
    rows = kept[np.lexsort((kept, along, ~used[kept]))]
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
    return _ZOOM.get(row.kind, 12)


def write(
    segments: Segments,
    numbering: Numbering,
    plan: Plan,
    distance: Any,
    limited: Run | None,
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
        columns.add(name, [code.get(values[row] or "", 0) for row in rows.tolist()], np.uint16)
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
    add_lines(columns, "line", segments.lines[rows[: numbering.used]], _SIMPLIFY_M, DEGREE)

    columns.add("tripRow", plan.demand.trip, np.uint32, delta=True)
    columns.add("tripStatus", plan.status, np.uint8)
    # One entry per driven trip from here on, in the order of the trips.
    if not np.array_equal(plan.row, np.flatnonzero(plan.status == DRIVING)):
        raise ValueError("journeys do not follow the trips that are driven")
    columns.add("journeyCar", plan.car, np.uint32)
    columns.add("journeyTime", plan.arrival - plan.departure, np.uint32)
    columns.add("journeyDecimetres", np.round(distance * 10), np.uint32)
    columns.add("carHousehold", plan.household, np.uint32, delta=True)
    if limited is not None:
        waited = limited.delay > 0
        columns.add("waitJourney", limited.journey[waited], np.uint32, delta=True)
        columns.add("waitOrdinal", limited.ordinal[waited], np.uint16)
        columns.add("waitTime", limited.delay[waited], np.uint32)
    columns.write(target, {"schemaVersion": SCHEMA_VERSION, **header, "texts": list(code)})


def write_shards(
    numbering: Numbering, plan: Plan, arrival: Any, header: dict[str, Any], target: Path
) -> list[tuple[str, int, int, int]]:
    """Routes by the hours in which they are driven: file, first minute, end, and journeys.

    `arrival` is the later one of both runs, so that a file serves both.
    """
    routes = plan.routes
    written = []
    for start in range(0, _DAY_MINUTES, SHARD_MINUTES):
        end = start + SHARD_MINUTES
        rows = np.flatnonzero((plan.departure < end * MINUTE_MS) & (arrival > start * MINUTE_MS))
        if not len(rows):
            continue
        part = routes.take(rows)
        columns = Columns()
        columns.add("journey", rows, np.uint32, delta=True)
        columns.add("routeEdges", np.diff(part.first), np.uint16)
        columns.add("routeBegin", part.begin, np.uint16)
        columns.add("routeEnd", part.end, np.uint16)
        columns.add("edge", numbering.edges(part.edge), np.int32, delta=True)
        columns.add("edgeLost", part.lost, np.uint16)
        name = f"roads-{start // 60:02d}.bin"
        columns.write(
            target / name,
            {"schemaVersion": SCHEMA_VERSION, **header, "startMinute": start, "endMinute": end},
        )
        written.append((name, start, end, len(rows)))
    return written


def inside(segments: Segments, area: Any) -> Any:
    """Segments whose middle lies in an area."""
    middle = shapely.line_interpolate_point(segments.lines, 0.5, normalized=True)
    shapely.prepare(area)
    return shapely.contains(area, middle)


def entries(first: Any, departure: Any, duration: Any) -> Any:
    """When every edge of every route is entered, in milliseconds since midnight."""
    begun: Sequence[int] = np.r_[0, np.cumsum(duration)]
    owner = np.repeat(np.arange(len(first) - 1), np.diff(first))
    return departure[owner] + np.asarray(begun)[:-1] - np.asarray(begun)[first[:-1]][owner]
