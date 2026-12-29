"""Prepares every mapped street and path for the map. This layer is for looking at, not for routing.

Which of these a walk may use is decided separately, in `walking/profile.py`.
"""

from collections.abc import Collection
from typing import Any

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely

from atlas_geo.geometry import clip
from atlas_geo.report import Report

MIN_ZOOM, MAX_ZOOM = 11, 13

# Drawn from MIN_ZOOM on. Streets follow one zoom later, tracks and paths another one.
_MAJOR = frozenset({"motorway", "expressway", "ramp", "wide", "medium"})
_MINOR = frozenset({"street", "narrow", "square", "connector", "service", "provisional"})
_PATHS = frozenset({"track", "path", "unmarked"})
SHOWN = _MAJOR | _MINOR | _PATHS
# What a street says about itself. Neighbouring pieces that agree in all of it become one line.
_KEYS = ["kind", "importance", "structure", "surface", "name", "refs"]
# Lines are joined within squares of this size, so that no feature spans many tiles.
_CELL_M = 2500


def first_zoom(row: Any) -> int:
    if row.kind in _MAJOR or row.importance is not None:
        return MIN_ZOOM
    return MIN_ZOOM + 1 if row.kind in _MINOR else MAX_ZOOM


def build(
    source: gpd.GeoDataFrame,
    refs: pd.Series,
    known_refs: Collection[str],
    country: Any,
    report: Report,
) -> gpd.GeoDataFrame:
    """Clip to Switzerland and join pieces between two junctions that read the same.

    `refs` are route numbers per uuid. Only numbers the atlas has a road for are kept.
    """
    shown = source[source["kind"].isin(SHOWN)]
    clipped = clip(shown, country)
    numbers = refs[refs.isin(known_refs)]
    joined = numbers.groupby(level=0).agg(lambda values: f";{';'.join(sorted(set(values)))};")
    clipped = clipped.assign(refs=clipped["uuid"].map(joined).astype(object))
    length = clipped.geometry.length
    named = clipped["name"].notna()
    report.count(
        "street",
        source=len(source),
        source_length_km=round(float(source.geometry.length.sum()) / 1000),
        dropped_not_a_street=source.loc[~source["kind"].isin(SHOWN), "kind"]
        .value_counts()
        .to_dict(),
        dropped_outside_switzerland=len(shown) - len(clipped),
        output=len(clipped),
        length_km=round(float(length.sum()) / 1000),
        length_km_by_kind=(length.groupby(clipped["kind"]).sum() / 1000).round().to_dict(),
        features_by_kind=clipped["kind"].value_counts().to_dict(),
        length_share_with_name=round(float(length[named].sum() / length.sum()), 4),
        without_surface=int(clipped["surface"].isna().sum()),
    )
    report.check(
        "street ids are unique",
        not source["uuid"].duplicated().any(),
        f"{int(source['uuid'].duplicated().sum())} duplicates",
    )
    result = _joined(clipped)
    difference = abs(float(result.geometry.length.sum() - length.sum()))
    report.count("street", drawn_features=len(result))
    report.check(
        "joining streets loses no length",
        difference < 1.0,
        f"{difference:.3f} m of {length.sum() / 1000:.0f} km",
    )
    result["ref"] = result["refs"].str.strip(";").str.split(";").str[0]
    return result


def _joined(frame: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    parts = frame[[*_KEYS, "geometry"]].explode(ignore_index=True)
    start = shapely.get_coordinates(shapely.get_point(parts.geometry.values, 0))
    cell = np.floor(start / _CELL_M).astype(np.int64)
    group = parts.assign(x=cell[:, 0], y=cell[:, 1]).groupby(
        ["x", "y", *_KEYS], dropna=False, sort=True
    )
    number = group.ngroup().to_numpy()
    order = np.argsort(number, kind="stable")
    lines = shapely.line_merge(
        shapely.multilinestrings(parts.geometry.values[order], indices=number[order])
    )
    first = np.unique(number[order], return_index=True)[1]
    merged = gpd.GeoDataFrame(
        parts[_KEYS].iloc[order[first]].reset_index(drop=True), geometry=lines, crs=frame.crs
    )
    return merged.explode(ignore_index=True)
