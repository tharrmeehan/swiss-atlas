"""Coordinate systems and topology helpers.

All metric work happens in LV95 (EPSG:2056). WGS84 longitude/latitude exists only in exports.
"""

import warnings
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import pyogrio
import shapely

LV95 = "EPSG:2056"
WGS84 = "EPSG:4326"

# Municipal borders are simplified together, so neighbours keep identical shared edges.
BOUNDARY_TOLERANCE_M = 5.0
FALLBACK_TOLERANCE_M = 250.0


def read(path: Path, layer: str, *, heights: bool = False, **options: Any) -> gpd.GeoDataFrame:
    """Read a source layer, insisting on LV95 so that no axis order or datum is guessed."""
    with warnings.catch_warnings():
        # Sources carry height and measure values; most uses need only the plan geometry.
        warnings.filterwarnings("ignore", message="Measured .* geometry types")
        frame = pyogrio.read_dataframe(path, layer=layer, **options)
    if options.get("read_geometry", True):
        # Some sources add a height system to LV95; only its horizontal part matters here.
        if frame.crs is None or frame.crs.to_2d().to_epsg() != 2056:
            raise ValueError(f"{path.name}:{layer} is {frame.crs}, expected {LV95}")
        frame = frame.set_crs(LV95, allow_override=True)
        if not heights:
            frame.geometry = shapely.force_2d(frame.geometry.values)
    return frame


def to_wgs84(frame: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    return frame.to_crs(WGS84)


def simplify_coverage(geometries: Any, tolerance: float) -> Any:
    """Simplify a polygon coverage without opening gaps or overlaps between neighbours."""
    if not shapely.coverage_is_valid(geometries):
        raise ValueError("polygons do not form a valid coverage")
    with np.errstate(invalid="ignore"):  # GEOS raises a harmless floating point flag
        simplified = shapely.coverage_simplify(geometries, tolerance)
    if not (shapely.is_valid(simplified).all() and shapely.coverage_is_valid(simplified)):
        raise ValueError(f"simplifying by {tolerance} m broke the coverage")
    return simplified


def dissolve(frame: gpd.GeoDataFrame, by: str) -> gpd.GeoSeries:
    """Union coverage members per group; shared edges cancel exactly."""
    groups = {
        key: shapely.coverage_union_all(group.geometry.values) for key, group in frame.groupby(by)
    }
    return gpd.GeoSeries(groups, crs=frame.crs)


def border_lines(municipalities: Any, cantons: Any, country: Any) -> dict[str, Any]:
    """Split coverage edges into country, canton and municipality borders.

    Every border appears once, at its highest level. Drawing polygon outlines instead would paint
    shared borders twice and mix the levels.
    """
    country_line = shapely.boundary(country)
    canton_lines = shapely.union_all(shapely.boundary(cantons))
    all_lines = shapely.union_all(shapely.boundary(municipalities))
    return {
        "country": shapely.line_merge(country_line),
        "canton": shapely.line_merge(shapely.difference(canton_lines, country_line)),
        "municipality": shapely.line_merge(shapely.difference(all_lines, canton_lines)),
    }


def clip(frame: gpd.GeoDataFrame, area: Any) -> gpd.GeoDataFrame:
    """Clip to an area, computing intersections only for features that cross its edge."""
    shapely.prepare(area)
    geometries = frame.geometry.values
    touching = shapely.intersects(area, geometries)
    inside = shapely.contains_properly(area, geometries)
    crossing = touching & ~inside
    clipped = np.array(geometries, dtype=object)
    clipped[crossing] = shapely.intersection(clipped[crossing], area)
    result = frame.copy()
    result.geometry = gpd.GeoSeries(clipped, index=frame.index, crs=frame.crs)
    result = result[touching]
    dimension = shapely.get_dimensions(geometries[touching])
    kept = shapely.get_dimensions(result.geometry.values) >= dimension
    return result[kept & ~result.geometry.is_empty]
