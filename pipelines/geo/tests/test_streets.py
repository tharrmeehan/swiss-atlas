"""The street layer: what the codes of the source mean, and what reaches the map."""

import json
from pathlib import Path
from typing import Any

import geopandas as gpd
import pandas as pd
import pyogrio
import pytest
import shapely

from atlas_geo import paths, streets
from atlas_geo.adapters import tlm3d
from atlas_geo.contracts import Catalog
from atlas_geo.geometry import LV95
from atlas_geo.report import Report

Built = tuple[Path, Catalog]


def frame(*rows: dict[str, Any]) -> gpd.GeoDataFrame:
    plain = {
        "kind": "street",
        "structure": None,
        "restriction": "none",
        "hiking": None,
        "surface": "hard",
        "importance": None,
        "name": None,
    }
    records = [plain | {"uuid": f"{index:032x}"} | row for index, row in enumerate(rows)]
    geometry = [shapely.LineString(record.pop("line")) for record in records]
    columns = pd.DataFrame(records).astype(object).where(lambda table: table.notna(), None)
    return gpd.GeoDataFrame(columns, geometry=geometry, crs=LV95)


COUNTRY = shapely.box(0, 0, 1000, 1000)


def build(source: gpd.GeoDataFrame, refs: dict[str, str] | None = None) -> gpd.GeoDataFrame:
    numbers = pd.Series(refs or {}, dtype=object)
    return streets.build(source, numbers, {"A1", "H3"}, COUNTRY, Report())


def test_unknown_code_stops_the_build_instead_of_losing_streets() -> None:
    codes = pd.Series([10, 999998, None, 77], name="OBJEKTART")
    with pytest.raises(KeyError, match=r"OBJEKTART.*77"):
        tlm3d._named(codes, tlm3d.STREET_KINDS)
    assert tlm3d._named(codes[:3], tlm3d.STREET_KINDS).tolist() == ["street", None, None]


def test_pieces_join_only_where_they_read_the_same() -> None:
    result = build(
        frame(
            {"line": [(0, 0), (100, 0)], "name": "Dorfstrasse"},
            {"line": [(100, 0), (200, 0)], "name": "Dorfstrasse"},
            {"line": [(200, 0), (300, 0)], "name": "Dorfstrasse", "structure": "bridge"},
            {"line": [(300, 0), (400, 0)]},
        )
    )
    assert sorted(result.geometry.length) == [100, 100, 200]
    assert set(result["name"].dropna()) == {"Dorfstrasse"}
    assert result["name"].isna().sum() == 1, "a missing name stays missing"


def test_streets_end_at_the_border_and_ferries_are_no_streets() -> None:
    result = build(
        frame(
            {"line": [(900, 500), (1100, 500)]},
            {"line": [(2000, 0), (2100, 0)]},
            {"line": [(0, 0), (500, 0)], "kind": "car_ferry"},
        )
    )
    assert result.geometry.length.tolist() == [100]


def test_only_numbers_the_atlas_knows_are_kept() -> None:
    source = frame({"line": [(0, 0), (100, 0)], "kind": "motorway"}, {"line": [(0, 9), (100, 9)]})
    result = build(source, {source["uuid"][0]: "A1", source["uuid"][1]: "K10"})
    by_kind = result.set_index("kind")
    assert by_kind.loc["motorway", "refs"] == ";A1;"
    assert by_kind.loc["motorway", "ref"] == "A1"
    assert pd.isna(by_kind.loc["street", "ref"])


def test_detail_grows_with_the_zoom(built: Built) -> None:
    def kinds(zoom: int) -> set[str]:
        """Without through and link roads, which appear early whatever their width."""
        table = pyogrio.read_dataframe(
            built[0] / "streets.pmtiles", layer="street", ZOOM_LEVEL=zoom, read_geometry=False
        )
        return set(table.loc[table["importance"].isna(), "kind"])

    assert "street" not in kinds(11) and "path" not in kinds(12)
    assert {"street", "narrow"} <= kinds(12)
    assert {"street", "track", "path"} <= kinds(13)


def test_published_streets_cover_the_country() -> None:
    counts = json.loads((paths.REPORTS / "build.json").read_text("utf-8"))["counts"]["street"]
    assert counts["length_km"] > 250_000
    # Liechtenstein and what lies just across the border. More would be a hole in the map.
    assert 5_000 < counts["dropped_outside_switzerland"] < 20_000
    assert sum(counts["dropped_not_a_street"].values()) < 500
    assert counts["length_km_by_kind"]["path"] > 50_000
