import json
import shutil
from dataclasses import replace
from pathlib import Path

import geopandas as gpd
import pyogrio
import pytest
import shapely

from atlas_geo import build, paths, sources
from atlas_geo.contracts import Catalog, Entity, EntityIndex
from atlas_geo.report import ValidationError

Built = tuple[Path, Catalog]


@pytest.fixture(scope="session")
def entities(built: Built) -> dict[str, Entity]:
    text = (built[0] / "index.json").read_text(encoding="utf-8")
    return {entity.id: entity for entity in EntityIndex.model_validate_json(text).entities}


def test_artifacts_match_their_catalog(built: Built) -> None:
    output, catalog = built
    assert build.verify(output) == catalog


def test_tampered_artifact_is_detected(built: Built, tmp_path: Path) -> None:
    copy = tmp_path / "copy"
    shutil.copytree(built[0], copy)
    with (copy / "index.json").open("a") as handle:
        handle.write(" ")
    with pytest.raises(sources.SourceError, match=r"index\.json"):
        build.verify(copy)


def test_build_is_deterministic(built: Built, fixture_profile: build.Profile) -> None:
    root = fixture_profile.work.parent / "second"
    again = build.run(
        replace(fixture_profile, output=root / "out", work=root / "work", report=root / "r.json")
    )
    assert again.artifacts == built[1].artifacts


def test_entities_nest_and_lie_inside_their_parent(entities: dict[str, Entity]) -> None:
    kinds = {entity.kind for entity in entities.values()}
    assert {"country", "canton", "municipality", "station"} <= kinds
    for entity in entities.values():
        if entity.kind == "municipality":
            parent = entities[entity.parent_id or ""]
            assert parent.kind == "canton"
            assert shapely.box(*parent.bbox).buffer(1e-4).contains(shapely.Point(entity.center))


def test_canton_figures_equal_the_sum_of_their_communes(entities: dict[str, Entity]) -> None:
    for number in (15, 16):
        communes = [
            entity
            for entity in entities.values()
            if entity.kind == "municipality" and entity.parent_id == f"canton:{number}"
        ]
        canton = entities[f"canton:{number}"]
        assert canton.population == sum(e.population or 0 for e in communes)
        assert canton.municipality_count == len(communes)


def test_unpublished_passenger_counts_are_absent_not_zero(entities: dict[str, Entity]) -> None:
    stations = [entity for entity in entities.values() if entity.kind == "station"]
    assert any(station.passengers is None for station in stations)
    assert all(s.passengers.per_day > 0 for s in stations if s.passengers is not None)


def test_tiles_contain_every_municipality_in_the_right_place(
    built: Built, entities: dict[str, Entity]
) -> None:
    west, south, east, north = built[1].bounds
    frame = pyogrio.read_dataframe(
        built[0] / "geography.pmtiles", layer="municipality", ZOOM_LEVEL=9
    )
    assert set(frame["id"]) == {e.id for e in entities.values() if e.kind == "municipality"}
    bounds = gpd.GeoSeries(frame.geometry).to_crs("EPSG:4326").total_bounds
    assert bounds == pytest.approx([west, south, east, north], abs=0.01)


def test_missing_commune_stops_the_release(
    fixture_profile: build.Profile, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    broken = tmp_path / "fixtures"
    shutil.copytree(paths.FIXTURES, broken)
    path = broken / f"{build.BOUNDARIES}.gpkg"
    territories = pyogrio.read_dataframe(path, layer="tlm_hoheitsgebiet")
    cantons = pyogrio.read_dataframe(path, layer="tlm_kantonsgebiet")
    path.unlink()
    pyogrio.write_dataframe(territories.iloc[1:], path, layer="tlm_hoheitsgebiet")
    pyogrio.write_dataframe(cantons, path, layer="tlm_kantonsgebiet", append=True)
    monkeypatch.setattr(paths, "FIXTURES", broken)

    output = tmp_path / "published"
    output.mkdir()
    (output / "previous").touch()
    profile = replace(
        fixture_profile, output=output, work=tmp_path / "work", report=tmp_path / "report.json"
    )
    with pytest.raises(ValidationError, match="official directory"):
        build.run(profile)

    assert (output / "previous").exists(), "a failed build must keep the published artifacts"
    checks = json.loads(profile.report.read_text())["checks"]
    assert any(not check["passed"] for check in checks)


def test_published_release_is_complete() -> None:
    """The committed national artifacts, not the fixture."""
    catalog = build.verify(paths.WEB_DATA)
    assert catalog.profile == "switzerland"
    counts = {layer.id: layer.feature_count for layer in catalog.layers}
    assert counts["canton"] == 26
    assert counts["municipality"] == 2110
    text = (paths.WEB_DATA / "index.json").read_text(encoding="utf-8")
    names = {e.id: e.name for e in EntityIndex.model_validate_json(text).entities}
    assert names["canton:1"] == "Zürich"
    assert names["municipality:351"] == "Bern"
    assert names["station:8503000"] == "Zürich HB"
