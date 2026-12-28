"""Derives municipalities, cantons, the country and their borders from one coverage."""

from dataclasses import dataclass
from typing import Any

import geopandas as gpd
import pandas as pd
import shapely

from atlas_geo.geometry import (
    BOUNDARY_TOLERANCE_M,
    border_lines,
    dissolve,
    simplify_coverage,
)
from atlas_geo.report import Report

# One canton's official area may differ from its simplified polygon by at most this share.
AREA_TOLERANCE = 0.002


@dataclass(frozen=True)
class Geography:
    municipalities: gpd.GeoDataFrame
    cantons: gpd.GeoDataFrame
    country: Any
    borders: gpd.GeoDataFrame


def build(
    territories: gpd.GeoDataFrame,
    canton_figures: pd.DataFrame,
    canton_codes: pd.DataFrame,
    communes: pd.DataFrame,
    report: Report,
) -> Geography:
    source = territories.geometry.values
    report.check(
        "source polygons are valid",
        bool(shapely.is_valid(source).all()),
        f"{int((~shapely.is_valid(source)).sum())} invalid of {len(source)}",
    )

    coverage = territories.copy()
    coverage.geometry = simplify_coverage(source, BOUNDARY_TOLERANCE_M)
    municipalities = coverage[coverage["is_municipality"]].reset_index(drop=True)
    _check_communes(municipalities, communes, report)

    canton_geometry = dissolve(coverage, "canton")
    cantons = canton_figures.merge(canton_codes, on="canton", validate="one_to_one")
    cantons = gpd.GeoDataFrame(
        cantons, geometry=cantons["canton"].map(canton_geometry).values, crs=territories.crs
    )
    _check_cantons(municipalities, cantons, canton_geometry, report)

    country = shapely.coverage_union_all(coverage.geometry.values)
    lines = border_lines(coverage.geometry.values, cantons.geometry.values, country)
    borders = gpd.GeoDataFrame(
        {"level": list(lines)}, geometry=list(lines.values()), crs=territories.crs
    )
    report.count(
        "municipality",
        source=len(territories),
        output=len(municipalities),
        excluded_lake_and_shared_territories=int((~territories["is_municipality"]).sum()),
        repaired=0,
    )
    report.count("canton", source=len(canton_figures), output=len(cantons))
    return Geography(municipalities, cantons, country, borders)


def _check_communes(
    municipalities: gpd.GeoDataFrame, communes: pd.DataFrame, report: Report
) -> None:
    built, official = set(municipalities["bfs"]), set(communes["bfs"])
    report.check(
        "communes match the official directory",
        built == official,
        f"{len(built)} built, {len(official)} official, "
        f"missing {sorted(official - built)[:5]}, unexpected {sorted(built - official)[:5]}",
    )
    report.check(
        "commune numbers are unique",
        not municipalities["bfs"].duplicated().any(),
        f"{int(municipalities['bfs'].duplicated().sum())} duplicates",
    )
    merged = municipalities.merge(communes, on="bfs", suffixes=("", "_official"))
    moved = merged[merged["canton"] != merged["canton_official"]]
    report.check("communes sit in their official canton", moved.empty, f"{len(moved)} differ")
    renamed = merged[merged["name"] != merged["name_official"]]
    report.count("municipality", names_differing_from_directory=len(renamed))


def _check_cantons(
    municipalities: gpd.GeoDataFrame,
    cantons: gpd.GeoDataFrame,
    canton_geometry: gpd.GeoSeries,
    report: Report,
) -> None:
    report.check(
        "every canton has geometry",
        set(cantons["canton"]) == set(canton_geometry.index),
        f"{len(cantons)} cantons with figures, {len(canton_geometry)} with geometry",
    )
    official = cantons["area_ha"]
    deviation = ((cantons.geometry.area / 1e4 - official) / official).abs()
    report.check(
        "dissolved canton areas match official areas",
        bool((deviation < AREA_TOLERANCE).all()),
        f"largest deviation {deviation.max():.4%}, allowed {AREA_TOLERANCE:.1%}",
    )
    totals = municipalities.groupby("canton")["population"].sum()
    mismatch = cantons.set_index("canton")["population"] - totals
    report.check(
        "commune populations add up to canton totals",
        bool((mismatch == 0).all()),
        f"largest difference {int(mismatch.abs().max())} people",
    )
