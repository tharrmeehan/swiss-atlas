"""Compares the simulated cars with the automatic counts of the federal roads office.

The counts are never used to correct anything. They include what the model leaves out: foreign cars,
through traffic, vans and lorries. Lorries are taken off with the published share.
"""

import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import shapely

from atlas_geo.adapters import statistics
from atlas_geo.roads import profile
from atlas_geo.roads.graph import RoadNetwork
from atlas_geo.roads.traffic import HOUR_MS, WINDOW_MS

COUNTS = "astra.traffic-counts"
# A station lies on its road, but the two sources can draw the road some metres apart.
_REACH_M = 100.0
_MAIN = ("motorway", "expressway", "primary", "secondary")
_PER_HOUR = HOUR_MS // WINDOW_MS
MORNING, EVENING = range(6, 9), range(16, 19)


@dataclass(frozen=True)
class Station:
    number: int
    name: str
    road: str
    # Directed edges it counts, one or two.
    edges: tuple[int, ...]
    counted: float
    modelled: float
    counted_morning: float
    modelled_morning: float
    counted_evening: float
    modelled_evening: float


def find(network: RoadNetwork, path: Path) -> tuple[Any, list[tuple[int, ...]]]:
    """The table of the stations, and the directed edges each one counts. Empty without a match."""
    table = statistics.traffic_counts(path)
    segments = network.segments
    kinds = [profile.KIND_ORDER.index(kind) for kind in _MAIN]
    rows = np.flatnonzero(np.isin(segments.kind, kinds) & segments.allowed.any(axis=1))
    points = shapely.points(table["east"], table["north"])
    station, found = shapely.STRtree(segments.lines[rows]).query(
        points, predicate="dwithin", distance=_REACH_M
    )
    heading = _headings(segments.lines)
    result: list[tuple[int, ...]] = []
    for index, row in enumerate(table.itertuples()):
        near = rows[found[station == index]]
        wanted = _reference(row.road)
        near = np.array(
            [n for n in near if wanted in {_plain(p) for p in (segments.ref[n] or "").split(";")}],
            dtype=np.int64,
        )
        if not len(near):
            result.append(())
            continue
        near = near[np.argsort(shapely.distance(segments.lines[near], points[index]))]
        main = near[0]
        edges = [2 * int(main) + side for side in range(2) if segments.allowed[main, side]]
        if len(edges) == 1:
            # The other carriageway is a road of its own.
            for other in near[1:]:
                if segments.allowed[other].sum() != 1:
                    continue
                edge = 2 * int(other) + int(segments.allowed[other, 1])
                turn = abs((heading[edge] - heading[edges[0]] + 180) % 360 - 180)
                if turn > 135:
                    edges.append(edge)
                    break
        result.append(tuple(edges) if len(edges) == 2 else ())
    return table, result


def compare(network: RoadNetwork, path: Path, entries: Any) -> tuple[list[Station], int]:
    """Stations with both directions on the network, and how many there are in all."""
    table, matched = find(network, path)
    stations = []
    for row, edges in zip(table.itertuples(), matched, strict=True):
        if not edges:
            continue
        hourly = entries[list(edges)].sum(axis=0).reshape(-1, _PER_HOUR).sum(axis=1)
        cars = 1 - row.heavy_percent / 100
        stations.append(
            Station(
                number=int(row.number),
                name=str(row.name),
                road=str(row.road),
                edges=edges,
                counted=row.weekday * cars,
                modelled=float(hourly.sum()),
                counted_morning=row.morning_peak * cars,
                modelled_morning=float(hourly[list(MORNING)].max()),
                counted_evening=row.evening_peak * cars,
                modelled_evening=float(hourly[list(EVENING)].max()),
            )
        )
    return stations, len(table)


def summary(stations: list[Station]) -> dict[str, float]:
    counted = np.array([station.counted for station in stations])
    modelled = np.array([station.modelled for station in stations])
    ratio = modelled / counted

    def total(name: str) -> float:
        return sum(getattr(station, name) for station in stations)

    return {
        "stations": len(stations),
        "total_ratio": round(float(modelled.sum() / counted.sum()), 3),
        "median_ratio": round(float(np.median(ratio)), 3),
        "ratio_25": round(float(np.percentile(ratio, 25)), 3),
        "ratio_75": round(float(np.percentile(ratio, 75)), 3),
        "correlation": round(float(np.corrcoef(counted, modelled)[0, 1]), 3),
        "morning_ratio": round(total("modelled_morning") / total("counted_morning"), 3),
        "evening_ratio": round(total("modelled_evening") / total("counted_evening"), 3),
    }


def _plain(text: str) -> str:
    return re.sub(r"\s", "", text).upper()


def _reference(road: str) -> str:
    """`A 1R` → `A1`, `H 18` → `18`, as OpenStreetMap writes them."""
    match = re.match(r"([AH])\s*(\d+)", road.strip().upper())
    if not match:
        return "?"
    return f"A{match[2]}" if match[1] == "A" else match[2]


def _headings(lines: Any) -> Any:
    start = shapely.get_coordinates(shapely.get_point(lines, 0))
    end = shapely.get_coordinates(shapely.get_point(lines, -1))
    ahead = np.degrees(np.arctan2(*(end - start).T)) % 360
    return np.column_stack([ahead, (ahead + 180) % 360]).reshape(-1)
