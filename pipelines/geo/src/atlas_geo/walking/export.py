"""Writes the walks of one region. The reader is `features/walking/data/region.ts`.

Departure, arrival, purpose and resident of a walk are not repeated here. They stay in
`population.bin`, so the two files cannot disagree about them.
"""

from pathlib import Path
from typing import Any
from uuid import UUID

import numpy as np

from atlas_geo.columns import Columns, add_lines
from atlas_geo.walking.graph import WalkNetwork
from atlas_geo.walking.journeys import Journeys

SCHEMA_VERSION = "1.0"
# About ten centimetres. People are looked at more closely than trains.
DEGREE = 1_000_000
_SIMPLIFY_M = 0.3


def write(
    journeys: Journeys,
    walk: WalkNetwork,
    against: Any,
    kinds: list[str],
    header: dict[str, Any],
    target: Path,
) -> int:
    """Returns the number of lines the walks use."""
    ways = journeys.ways
    used, line = np.unique(ways.paths.lines, return_inverse=True)
    columns = Columns()
    columns.add("tripRow", journeys.trip, np.uint32, delta=True)
    columns.add("tripStatus", journeys.status, np.uint8)
    walked = journeys.way >= 0
    # One entry per walk, in the order of the trips. The lowest bit is the direction.
    columns.add("walkWay", journeys.way[walked] * 2 + journeys.backwards[walked], np.uint32)
    columns.add("wayLines", np.diff(ways.paths.first), np.uint16)
    columns.add("wayDecimetres", np.round(ways.distance * 10), np.uint32)
    columns.add("wayLine", line.reshape(-1) * 2 + against, np.uint32)
    code = {kind: number for number, kind in enumerate(kinds)}
    streets = walk.streets.iloc[used]
    columns.add("lineKind", streets["kind"].map(code), np.uint8)
    identity = b"".join(UUID(uuid).bytes for uuid in streets["uuid"])
    columns.add("lineId", np.frombuffer(identity, dtype=np.uint8), np.uint8)
    add_lines(columns, "line", walk.network.lines[used], _SIMPLIFY_M, DEGREE)
    columns.write(target, {"schemaVersion": SCHEMA_VERSION, **header})
    return len(used)
