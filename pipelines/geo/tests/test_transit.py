"""The timetable build on the offline extract and on the published files."""

import gzip
import json
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import pytest
import shapely

from atlas_geo import paths
from atlas_geo.columns import Columns
from atlas_geo.contracts import Catalog, TransitManifest
from atlas_geo.transit.export import DEGREE

Built = tuple[Path, Catalog]


def read(path: Path) -> tuple[dict[str, Any], dict[str, Any]]:
    """An independent reader of the documented file layout."""
    body = gzip.decompress(path.read_bytes())
    size = int.from_bytes(body[:4], "little")
    header = json.loads(body[4 : 4 + size])
    base = -(-(4 + size) // 8) * 8
    columns = {}
    for entry in header["columns"]:
        dtype = np.dtype(entry["type"]).newbyteorder("<")
        assert entry["offset"] % 8 == 0
        values = np.frombuffer(body, dtype, entry["length"], base + entry["offset"])
        columns[entry["name"]] = np.cumsum(values, dtype=np.int64) if entry["delta"] else values
    return header, columns


def manifest(folder: Path) -> TransitManifest:
    return TransitManifest.model_validate_json((folder / "transit.json").read_text("utf-8"))


def test_columns_survive_a_round_trip(tmp_path: Path) -> None:
    columns = Columns()
    columns.add("odd", [1, 2, 255], np.uint8)
    columns.add("rising", [5, 5, 255, 500], np.uint8, delta=True)
    columns.write(tmp_path / "x.bin", {"name": "Zürich"})
    header, values = read(tmp_path / "x.bin")
    assert header["name"] == "Zürich"
    assert values["odd"].tolist() == [1, 2, 255]
    assert values["rising"].tolist() == [5, 5, 255, 500]


def test_values_that_do_not_fit_are_refused() -> None:
    with pytest.raises(ValueError, match="does not fit"):
        Columns().add("big", [256], np.uint8)


@pytest.fixture(scope="session")
def rail(built: Built) -> tuple[dict[str, Any], dict[str, Any]]:
    return read(built[0] / "transit-rail.bin")


def test_every_scheduled_trip_is_counted_once(built: Built) -> None:
    info = manifest(built[0])
    for mode in info.modes:
        _, columns = read(built[0] / mode.path)
        width = -(-len(mode.daily.complete) // 8)
        bits = np.unpackbits(columns["dayBits"].reshape(-1, width), axis=1)
        runs = bits[columns["tripDays"]].sum(axis=0)[: len(mode.daily.complete)]
        groups = mode.daily
        counted = np.sum(
            [groups.complete, groups.partial, groups.unmapped, groups.on_request], axis=0
        )
        assert counted.tolist() == runs.tolist()


def test_extract_covers_the_special_cases(built: Built) -> None:
    modes = {mode.mode: mode for mode in manifest(built[0]).modes}
    assert set(modes) == {"rail", "bus"}, "the cable car has no departures, so it is left out"
    assert sum(modes["bus"].daily.on_request) > 0
    assert sum(modes["rail"].daily.complete) > 0


def test_paths_connect_the_stops_they_belong_to(rail: Any) -> None:
    _, columns = rail
    last = np.cumsum(columns["legSteps"].astype(np.int64)) - 1
    lon = columns["legLon"] + np.add.reduceat(
        columns["stepLon"].astype(np.int64), np.r_[0, last[:-1] + 1]
    )
    lat = columns["legLat"] + np.add.reduceat(
        columns["stepLat"].astype(np.int64), np.r_[0, last[:-1] + 1]
    )
    here = np.flatnonzero(columns["patternLeg"] >= 0)
    leg = columns["patternLeg"][here]
    start, end = columns["patternStop"][here], columns["patternStop"][here + 1]

    def distance(a_lon: Any, a_lat: Any, stop: Any) -> Any:
        first = gpd.GeoSeries(shapely.points(a_lon / DEGREE, a_lat / DEGREE), crs=4326)
        second = gpd.GeoSeries(
            shapely.points(columns["stopLon"][stop] / DEGREE, columns["stopLat"][stop] / DEGREE),
            crs=4326,
        )
        return shapely.distance(first.to_crs(2056).values, second.to_crs(2056).values)

    assert distance(columns["legLon"][leg], columns["legLat"][leg], start).max() < 252
    assert distance(lon[leg], lat[leg], end).max() < 252


def test_published_timetable_is_complete() -> None:
    info = manifest(paths.WEB_DATA)
    assert [mode.mode for mode in info.modes] == ["rail", "tram", "bus", "ferry", "cableway"]
    for mode in info.modes:
        header, columns = read(paths.WEB_DATA / mode.path)
        assert header["mode"] == mode.mode
        assert len(columns["tripStart"]) == mode.trips
        assert mode.stop_pairs_with_path / mode.stop_pairs > 0.95
        assert len(mode.daily.complete) == 364


@pytest.mark.parametrize(
    ("origin", "destination", "low", "high"),
    [
        # Lines with a well-known length. A wrong turn would show at once.
        ("Zürich HB", "Bern", 115, 125),  # new line Mattstetten-Rothrist
        ("Bern", "Thun", 29, 33),
        ("Visp", "Spiez", 52, 58),  # Lötschberg base tunnel
        ("Sugiez", "Ins", 4, 5),  # the federal network has a gap here
        ("Rosshäusern", "Gümmenen", 5, 6),  # and here
        ("Arth-Goldau", "Bellinzona", 105, 115),  # Gotthard base tunnel, 20 km less than the pass
    ],
)
def test_published_rail_paths_have_known_lengths(
    origin: str, destination: str, low: float, high: float
) -> None:
    header, columns = read(paths.WEB_DATA / "transit-rail.bin")
    names = np.array(header["stopNames"])[columns["stopName"]]
    start = names[columns["patternStop"][:-1]] == origin
    end = names[columns["patternStop"][1:]] == destination
    legs = np.unique(columns["patternLeg"][:-1][start & end])
    legs = legs[legs >= 0]
    assert len(legs) > 0
    steps = np.r_[0, np.cumsum(columns["legSteps"].astype(np.int64))]
    for leg in legs:
        part = slice(steps[leg], steps[leg + 1])
        lon = columns["legLon"][leg] + np.r_[0, np.cumsum(columns["stepLon"][part], dtype=np.int64)]
        lat = columns["legLat"][leg] + np.r_[0, np.cumsum(columns["stepLat"][part], dtype=np.int64)]
        line = shapely.LineString(np.column_stack([lon, lat]) / DEGREE)
        kilometres = gpd.GeoSeries([line], crs=4326).to_crs(2056).length[0] / 1000
        assert low <= kilometres <= high
