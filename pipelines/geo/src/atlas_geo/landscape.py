"""Prepares lakes, rivers, land cover and place names for an island map of Switzerland."""

from typing import Any

import geopandas as gpd
import shapely

from atlas_geo.geometry import clip
from atlas_geo.report import Report

# TLMRegio stream class (4 = largest rivers) → first zoom
RIVER_ZOOM = {4: 5, 5: 7, 6: 8, 7: 9, 8: 10, 9: 11, 10: 12}
# Allowed difference between the recorded area of a lake and its map outline.
LAKE_AREA_TOLERANCE = 0.15
_LARGEST_RIVER_CLASSES = frozenset({4, 5, 6, 7, 8, 9})


def area_zoom(area_km2: float) -> int:
    """First zoom at which a polygon covers enough pixels to be recognisable."""
    for zoom, minimum in ((5, 8.0), (6, 4.0), (7, 1.5), (8, 0.5), (9, 0.15), (10, 0.04)):
        if area_km2 >= minimum:
            return zoom
    return 11


def place_zoom(row: Any) -> int:
    first: dict[str, int] = {
        "city": 5 if row.major else 7,
        "town": 8,
        "village": 10,
        "hamlet": 11,
        "peak": 8 if row.major else 10,
        "pass": 9,
    }
    return first[row.place]


def lakes(source: gpd.GeoDataFrame, country: Any, report: Report) -> gpd.GeoDataFrame:
    """Lakes that touch Switzerland. Border lakes stay whole; half a lake would be misleading."""
    shapely.prepare(country)
    selected = source[shapely.intersects(country, source.geometry.values)].reset_index(drop=True)
    report.count(
        "lake",
        source=len(source),
        output=len(selected),
        dropped_outside_switzerland=len(source) - len(selected),
        named=int(selected["name"].notna().sum()),
    )
    return selected


def lake_aliases(
    lakes: gpd.GeoDataFrame, labels: gpd.GeoDataFrame, report: Report
) -> dict[str, list[str]]:
    """Names in other languages by lake uuid.

    Matched by place and size, never by name: the labelled point must lie in the lake and the
    recorded area must fit. The size keeps names of single basins off the whole lake.
    """
    named = lakes[lakes["name"].notna()]
    joined = labels.sjoin(named[["uuid", "geometry"]], predicate="within")
    area = joined["uuid"].map(named.set_index("uuid").geometry.area) / 1e6
    joined = joined[((joined["area_km2"] - area) / area).abs() < LAKE_AREA_TOLERANCE]
    report.count(
        "lake",
        with_labels_in_other_languages=int(joined["uuid"].nunique()),
        wikidata_lakes_not_matched=int(labels["item"].nunique() - joined["item"].nunique()),
    )
    return {uuid: sorted(set(group["label"])) for uuid, group in joined.groupby("uuid")}


def lake_cantons(lakes: gpd.GeoDataFrame, cantons: gpd.GeoDataFrame) -> dict[str, int]:
    """Canton number of every lake that lies entirely in one canton."""
    inside = lakes[["uuid", "geometry"]].sjoin(cantons[["canton", "geometry"]], predicate="within")
    return dict(zip(inside["uuid"], inside["canton"], strict=True))


def rivers(source: gpd.GeoDataFrame, country: Any, report: Report) -> gpd.GeoDataFrame:
    large = source[source["size"].isin(_LARGEST_RIVER_CLASSES)]
    selected = clip(large, country)
    report.count(
        "river",
        source=len(source),
        output=len(selected),
        dropped_smallest_class=len(source) - len(large),
        dropped_outside_switzerland=len(large) - len(selected),
    )
    return selected


def landcover(source: gpd.GeoDataFrame, country: Any, report: Report) -> gpd.GeoDataFrame:
    invalid = ~shapely.is_valid(source.geometry.values)
    repaired = source.copy()
    if invalid.any():
        repaired.loc[invalid, "geometry"] = shapely.make_valid(source.geometry.values[invalid])
    selected = clip(repaired, country)
    selected = selected.assign(area=(selected.geometry.area / 1e6).round(3))
    report.count(
        "landcover",
        source=len(source),
        output=len(selected),
        repaired=int(invalid.sum()),
        dropped_outside_switzerland=len(source) - len(selected),
    )
    return selected[["cover", "area", "geometry"]]


def places(source: gpd.GeoDataFrame, country: Any, report: Report) -> gpd.GeoDataFrame:
    shapely.prepare(country)
    selected = source[shapely.intersects(country, source.geometry.values)]
    report.count(
        "place",
        source=len(source),
        output=len(selected),
        dropped_outside_switzerland=len(source) - len(selected),
    )
    return selected.reset_index(drop=True)
