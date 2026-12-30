"""Writes the compact binary files the browser reads without parsing.

Layout, before gzip: a 32-bit length, a JSON header of that length, then little-endian arrays at the
8-byte aligned offsets the header gives. `apps/web/src/domain/container.ts` is the reader.
"""

import gzip
import json
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import shapely

from atlas_geo.geometry import LV95, WGS84


class Columns:
    """Collects arrays in their smallest fitting type."""

    def __init__(self) -> None:
        self.arrays: dict[str, tuple[Any, bool]] = {}

    def add(self, name: str, values: Any, dtype: Any, *, delta: bool = False) -> None:
        """`delta` stores differences, which compress far better for sorted values."""
        values = np.asarray(values, dtype=np.int64)
        stored = np.diff(values, prepend=0) if delta else values
        info = np.iinfo(dtype)
        if len(stored) and not (info.min <= stored.min() and stored.max() <= info.max):
            raise ValueError(f"{name} does not fit {np.dtype(dtype).name}")
        self.arrays[name] = (stored.astype(np.dtype(dtype).newbyteorder("<")), delta)

    def write(self, path: Path, header: dict[str, Any]) -> None:
        path.write_bytes(self.pack(header))

    def pack(self, header: dict[str, Any], level: int = 9) -> bytes:
        entries, offset = [], 0
        for name, (array, delta) in self.arrays.items():
            entries.append(
                {
                    "name": name,
                    "type": array.dtype.name,
                    "length": len(array),
                    "offset": offset,
                    "delta": delta,
                }
            )
            offset = _aligned(offset + array.nbytes)
        text = json.dumps(
            header | {"columns": entries}, ensure_ascii=False, separators=(",", ":")
        ).encode()
        body = bytearray(_aligned(4 + len(text)))
        body[:4] = len(text).to_bytes(4, "little")
        body[4 : 4 + len(text)] = text
        for array, _ in self.arrays.values():
            body += array.tobytes()
            body += bytes(_aligned(len(body)) - len(body))
        # A fixed time stamp keeps two builds from the same sources identical.
        return gzip.compress(bytes(body), compresslevel=level, mtime=0)


def add_lines(
    columns: Columns, name: str, lines: Any, tolerance_m: float | None, degree: int
) -> None:
    """Lines as a first point and steps to the following ones, in parts of a degree.

    Thinning moves a line by at most `tolerance_m` and never its ends.
    """
    thinned = (
        lines
        if tolerance_m is None
        else shapely.simplify(lines, tolerance_m, preserve_topology=False)
    )
    degrees = gpd.GeoSeries(thinned, crs=LV95).to_crs(WGS84).values
    points = np.round(shapely.get_coordinates(degrees) * degree).astype(np.int64)
    counts = shapely.get_num_points(thinned)
    first = np.r_[0, np.cumsum(counts)][:-1]
    steps = np.diff(points, axis=0, prepend=points[:1])
    inner = np.ones(len(points), dtype=np.bool_)
    inner[first] = False
    columns.add(f"{name}Lon", points[first, 0], np.int32)
    columns.add(f"{name}Lat", points[first, 1], np.int32)
    columns.add(f"{name}Steps", counts - 1, np.uint16)
    columns.add("stepLon", steps[inner, 0], np.int16)
    columns.add("stepLat", steps[inner, 1], np.int16)


def _aligned(size: int) -> int:
    return (size + 7) // 8 * 8
