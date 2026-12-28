"""Writes one compact timetable file per mode.

Layout, before gzip: a 32-bit length, a JSON header of that length, then little-endian arrays at the
8-byte aligned offsets the header gives. The browser reads the arrays in place without parsing.
`apps/web/src/features/mobility/data/container.ts` is the reader.
"""

import gzip
import json
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import polars as pl
import shapely

from atlas_geo.geometry import LV95, WGS84
from atlas_geo.transit.gtfs import Feed
from atlas_geo.transit.matching import ModePaths

SCHEMA_VERSION = "1.0"
# About one metre in Switzerland.
DEGREE = 100_000
# Largest distance, in metres, that thinning may move a path.
SIMPLIFY_M = {"rail": 3.0, "tram": 1.5, "bus": 2.0, "ferry": 5.0, "cableway": 1.0}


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
        path.write_bytes(gzip.compress(bytes(body), compresslevel=9, mtime=0))


def _aligned(size: int) -> int:
    return (size + 7) // 8 * 8


def write_mode(mode: str, feed: Feed, paths: ModePaths, target: Path) -> dict[str, int]:
    trips = feed.trips.filter(pl.col("mode") == mode)
    columns = Columns()
    header: dict[str, Any] = {"schemaVersion": SCHEMA_VERSION, "mode": mode}

    # Stops
    used, stop = np.unique(paths.stops, return_inverse=True)
    stops = feed.stops[used]
    header["stopNames"], names = _codes(stops["name"].to_list())
    header["platforms"], platforms = _codes(stops["platform"].to_list())
    columns.add("stopNumber", stops["number"], np.uint32)
    columns.add("stopName", names, np.uint16)
    columns.add("stopPlatform", platforms, np.uint16)
    columns.add("stopLon", (stops["lon"].to_numpy() * DEGREE).round(), np.int32)
    columns.add("stopLat", (stops["lat"].to_numpy() * DEGREE).round(), np.int32)

    # Patterns and the legs between their stops
    columns.add("patternLength", np.diff(paths.first), np.uint8)
    columns.add("patternStop", stop.reshape(-1), np.uint16)
    columns.add("patternLeg", paths.legs, np.int32)
    _add_legs(columns, paths.lines, SIMPLIFY_M[mode])

    # Journeys: everything trips share except their start and service days
    keys = ["pattern_idx", "profile_idx", "route_idx", "headsign"]
    journeys = trips.select(keys).unique().sort(keys).with_row_index("journey")
    trips = trips.join(journeys, on=keys).sort("journey", "start", "number", "mask_idx")
    profile, journey_profile = np.unique(journeys["profile_idx"].to_numpy(), return_inverse=True)
    route, journey_route = np.unique(journeys["route_idx"].to_numpy(), return_inverse=True)
    header["headsigns"], headsigns = _codes(journeys["headsign"].to_list())
    pattern = np.searchsorted(paths.patterns, journeys["pattern_idx"].to_numpy())
    columns.add("journeyPattern", pattern, np.uint16, delta=True)
    columns.add("journeyProfile", journey_profile, np.uint16)
    columns.add("journeyRoute", journey_route, np.uint16)
    columns.add("journeyHeadsign", headsigns, np.uint16)

    times = feed.profiles[profile]
    columns.add("profileLength", times["run"].list.len(), np.uint8)
    columns.add(
        "profileRun", times.select("run").explode("run", empty_as_null=False).to_series(), np.uint16
    )
    columns.add(
        "profileDwell",
        times.select("dwell").explode("dwell", empty_as_null=False).to_series(),
        np.uint16,
    )

    closed = times.select("closed").explode("closed", empty_as_null=False).to_series()
    columns.add("profileClosed", closed, np.uint8)

    routes = feed.routes[route]
    header["agencies"], agency = _codes(routes["agency"].to_list())
    header["routes"] = [
        {
            "id": row["route_id"],
            "name": row["name"],
            "category": row["category"],
            "type": row["route_type"],
            "agency": int(code),
            "onRequest": row["on_request"],
        }
        for row, code in zip(routes.iter_rows(named=True), agency, strict=True)
    ]

    # Trips
    mask, trip_mask = np.unique(trips["mask_idx"].to_numpy(), return_inverse=True)
    columns.add("tripJourney", trips["journey"], np.uint8, delta=True)
    columns.add("tripStart", trips["start"], np.uint16)
    columns.add("tripDays", trip_mask, np.uint16)
    if mode == "rail":
        columns.add("tripNumber", trips["number"], np.uint32)
    columns.add("dayBits", np.packbits(feed.masks[mask], axis=1).reshape(-1), np.uint8)

    columns.write(target, header)
    return {
        "stops": len(used),
        "patterns": len(paths.patterns),
        "legs": len(paths.lines),
        "routes": len(route),
        "journeys": journeys.height,
        "trips": trips.height,
    }


def _codes(values: list[str]) -> tuple[list[str], Any]:
    texts, codes = np.unique(np.array(values, dtype=object).astype(str), return_inverse=True)
    return [str(text) for text in texts], codes.reshape(-1)


def _add_legs(columns: Columns, lines: Any, tolerance_m: float) -> None:
    """Legs as a first point and steps to the following ones, in 1/100,000 degree."""
    thinned = shapely.simplify(lines, tolerance_m, preserve_topology=False)
    degrees = gpd.GeoSeries(thinned, crs=LV95).to_crs(WGS84).values
    points = np.round(shapely.get_coordinates(degrees) * DEGREE).astype(np.int64)
    counts = shapely.get_num_points(thinned)
    first = np.r_[0, np.cumsum(counts)][:-1]
    steps = np.diff(points, axis=0, prepend=points[:1])
    inner = np.ones(len(points), dtype=np.bool_)
    inner[first] = False
    columns.add("legLon", points[first, 0], np.int32)
    columns.add("legLat", points[first, 1], np.int32)
    columns.add("legSteps", counts - 1, np.uint16)
    columns.add("stepLon", steps[inner, 0], np.int16)
    columns.add("stepLat", steps[inner, 1], np.int16)
