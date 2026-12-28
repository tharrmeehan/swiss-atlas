from pathlib import Path

import geopandas as gpd
import pandas as pd
import pytest
from shapely.geometry import LineString

from atlas_geo import mobility
from atlas_geo.adapters import directory, tlmregio, transport
from atlas_geo.report import Report


@pytest.mark.parametrize(
    ("value", "expected"),
    [("Zug", ["train"]), ("Bus / Zug / Tram", ["bus", "train", "tram"]), (" ", []), (None, [])],
)
def test_parse_modes(value: str | None, expected: list[str]) -> None:
    assert transport.parse_modes(value) == expected


def test_unknown_mode_fails_instead_of_vanishing() -> None:
    with pytest.raises(KeyError, match="Hyperloop"):
        transport.parse_modes("Bus / Hyperloop")


@pytest.mark.parametrize("placeholder", ["N_A", "N_P", "UNK", "", None])
def test_placeholder_names_become_absent(placeholder: str | None) -> None:
    assert tlmregio.clean_name(placeholder) is None


def test_canton_labels_lose_the_word_canton(tmp_path: Path) -> None:
    path = tmp_path / "labels.csv"
    path.write_text(
        "code,lang,label\n"
        "CH-GR,de,Kanton Graubünden\n"
        "CH-GR,en,Canton of the Grisons\n"
        "CH-GR,fr,canton des Grisons\n"
        "CH-AG,fr,canton d'Argovie\n"
        "CH-ZH,rm,Chantun Turitg\n"
        "2196,de,Freiburg im Üechtland\n",
        encoding="utf-8",
    )
    assert directory.aliases(path) == {
        "CH-GR": ["Graubünden", "Grisons"],
        "CH-AG": ["Argovie"],
        "CH-ZH": ["Turitg"],
        "2196": ["Freiburg im Üechtland"],
    }


def test_commune_canton_follows_levels_with_reused_codes(tmp_path: Path) -> None:
    path = tmp_path / "communes.csv"
    path.write_text(
        "HistoricalCode,BfsCode,Level,Parent,Name,ShortName\n"
        "1,1,1,,Zürich,ZH\n"
        "2,2,1,,Bern / Berne,BE\n"
        "500,112,2,1,Bezirk Zürich,Zürich\n"
        "600,241,2,2,Biel,Biel\n"
        "600,261,3,500,Zürich,Zürich\n"
        "500,371,3,600,Biel/Bienne,Biel/Bienne\n",
        encoding="utf-8",
    )
    communes = directory.communes(path).set_index("bfs")["canton"]
    assert communes.to_dict() == {261: 1, 371: 2}


def test_latest_passenger_year_wins(tmp_path: Path) -> None:
    path = tmp_path / "passengers.csv"
    path.write_text(
        "uic;bahnhof_gare_stazione;jahr_annee_anno;dtv_tjm_tgm\n"
        "8503000.0;Zürich HB;2025;449800.0\n"
        "8503000.0;Zürich HB;2018;471300.0\n"
        "8500001.0;No value;2025;\n",
        encoding="utf-8",
    )
    assert directory.passengers(path) == {8503000: (449800, 2025)}


def test_line_ending_far_from_its_node_loses_that_name() -> None:
    lines = [LineString([(0, 0), (100, 0)]), LineString([(100, 0), (200, 0)])]
    segments = gpd.GeoDataFrame(
        {
            "source_id": ["a", "b"],
            "operator_code": "X",
            "operator_number": "1",
            "from_name": ["Broc", "Bulle"],
            "to_name": ["Basel", "Gruyères"],
            "from_number": [1, 2],
            "to_number": [3, 4],
            "from_offset_m": [0.5, 20.0],
            "to_offset_m": [106_000.0, 60.0],
        },
        geometry=lines,
        crs="EPSG:2056",
    )
    points = gpd.GeoDataFrame({"number": [1], "modes": [["train"]]})
    report = Report()
    result = mobility.rail(segments, points, {"1": "Example"}, report).set_index("source_id")
    assert result.loc["a", "from_name"] == "Broc"
    assert pd.isna(result.loc["a", "to_name"])
    assert result.loc["b", "to_name"] == "Gruyères"
    assert report.counts["rail"]["names_removed_for_wrong_node_reference"] == 1
