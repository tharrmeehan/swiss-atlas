from pathlib import Path

import geopandas as gpd
import numpy as np
import pytest
import shapely
from shapely.geometry import LineString, box

from atlas_geo import geometry, landscape
from atlas_geo.report import Report


def test_read_rejects_other_coordinate_systems(tmp_path: Path) -> None:
    path = tmp_path / "wgs84.gpkg"
    frame = gpd.GeoDataFrame({"a": [1]}, geometry=[box(7, 46, 8, 47)], crs="EPSG:4326")
    frame.to_file(path, layer="x")
    with pytest.raises(ValueError, match="expected EPSG:2056"):
        geometry.read(path, "x")


def test_longitude_comes_first_after_transformation() -> None:
    frame = gpd.GeoDataFrame(geometry=[shapely.Point(2_600_000, 1_200_000)], crs=geometry.LV95)
    point = geometry.to_wgs84(frame).geometry.iloc[0]
    assert point.x == pytest.approx(7.4386, abs=1e-3)
    assert point.y == pytest.approx(46.9511, abs=1e-3)


def test_simplified_neighbours_still_share_their_border() -> None:
    wiggle = [(100 + (3 if i % 2 else -3), i * 10) for i in range(1, 10)]
    left = shapely.Polygon([(0, 0), (100, 0), *wiggle, (100, 100), (0, 100)])
    right = shapely.Polygon([(100, 0), (200, 0), (200, 100), (100, 100), *reversed(wiggle)])
    simplified = geometry.simplify_coverage(np.array([left, right]), 20)
    assert (
        shapely.get_num_coordinates(simplified).sum()
        < shapely.get_num_coordinates([left, right]).sum()
    )
    assert shapely.area(simplified).sum() == pytest.approx(200 * 100)
    assert shapely.intersection(*simplified).area == 0


def test_overlapping_polygons_are_not_a_coverage() -> None:
    with pytest.raises(ValueError, match="valid coverage"):
        geometry.simplify_coverage(np.array([box(0, 0, 2, 2), box(1, 0, 3, 2)]), 1)


def test_each_border_appears_once_at_its_highest_level() -> None:
    # Two cantons side by side; the left one has two communes stacked on top of each other.
    communes = np.array([box(0, 0, 1, 1), box(0, 1, 1, 2), box(1, 0, 2, 2)])
    cantons = np.array([box(0, 0, 1, 2), box(1, 0, 2, 2)])
    lines = geometry.border_lines(communes, cantons, box(0, 0, 2, 2))
    assert lines["country"].length == pytest.approx(8)
    assert lines["canton"].length == pytest.approx(2)
    assert lines["municipality"].length == pytest.approx(1)
    assert not lines["canton"].overlaps(lines["country"])


def test_clip_cuts_crossing_features_and_drops_touching_ones() -> None:
    frame = gpd.GeoDataFrame(
        {"name": ["inside", "crossing", "outside", "touching"]},
        geometry=[
            LineString([(1, 1), (2, 2)]),
            LineString([(5, 5), (15, 5)]),
            LineString([(20, 20), (30, 30)]),
            LineString([(10, 0), (20, 0)]),
        ],
        crs=geometry.LV95,
    )
    result = geometry.clip(frame, box(0, 0, 10, 10)).set_index("name").geometry
    assert list(result.index) == ["inside", "crossing"]
    assert result["crossing"].length == pytest.approx(5)


def test_lake_labels_need_the_right_place_and_size() -> None:
    lakes = gpd.GeoDataFrame(
        {"uuid": ["big", "small"], "name": ["Grosser See", "Kleiner See"]},
        geometry=[box(0, 0, 10_000, 10_000), box(20_000, 0, 21_000, 1_000)],
        crs=geometry.LV95,
    )
    labels = gpd.GeoDataFrame(
        {
            "item": ["Q1", "Q2", "Q3"],
            "area_km2": [103.0, 25.0, 1.0],
            "label": ["Big Lake", "One basin of it", "Lake elsewhere"],
        },
        geometry=gpd.points_from_xy([5_000, 2_000, 50_000], [5_000, 2_000, 50_000]),
        crs=geometry.LV95,
    )
    report = Report()
    assert landscape.lake_aliases(lakes, labels, report) == {"big": ["Big Lake"]}
    assert report.counts["lake"]["wikidata_lakes_not_matched"] == 2
