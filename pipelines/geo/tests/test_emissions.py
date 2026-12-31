import csv
import json
import shutil
from dataclasses import replace
from pathlib import Path

import pytest

from atlas_geo import build, emissions, paths, sources
from atlas_geo.contracts import EmissionRegister

SOURCE = sources.load_manifest()[emissions.ENERGY]


def write(path: Path, rows: list[list[object]]) -> Path:
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["measure", "mode", "year", "value", "unit", "cell"])
        writer.writerows(rows)
    return path


def table(path: Path, emitted: object, travelled: object, unit: str = "Mt CO2e") -> Path:
    return write(
        path,
        [
            ["emissions", "Eisenbahn", 2023, 9, unit, "T7"],
            ["emissions", "Eisenbahn", 2024, emitted, unit, "U7"],
            ["passenger_km", "Eisenbahn", 2024, travelled, "million pkm", "U27"],
        ],
    )


def test_a_factor_is_emissions_over_passenger_kilometres_of_one_year(tmp_path: Path) -> None:
    # 0.02 million tonnes over 10,000 million pkm are 2 g each.
    [factor] = emissions.register(SOURCE, table(tmp_path / "t.csv", 0.02, 10_000)).factors
    assert factor.grams_per_km == pytest.approx(2)
    assert factor.basis == "passenger_km"
    assert [entry.record for entry in factor.inputs] == ["Sheet 1, cell U7", "Sheet 1, cell U27"]
    assert factor.boundary == emissions.BOUNDARY.id


@pytest.mark.parametrize(
    ("emitted", "travelled", "unit"),
    [(0, 10_000, "Mt CO2e"), (0.02, 0, "Mt CO2e"), (0.02, 10_000, "kt CO2e")],
)
def test_unusable_figures_stop_the_build(
    tmp_path: Path, emitted: float, travelled: float, unit: str
) -> None:
    with pytest.raises(ValueError, match="rail"):
        emissions.register(SOURCE, table(tmp_path / "t.csv", emitted, travelled, unit))


def test_a_missing_year_is_not_replaced_by_another(tmp_path: Path) -> None:
    rows = [["emissions", "Eisenbahn", 2023, 1, "Mt CO2e", "T7"]]
    with pytest.raises(KeyError):
        emissions.register(SOURCE, write(tmp_path / "t.csv", rows))


def test_snapshot_agrees_with_the_totals_of_the_publisher() -> None:
    """Sums the workbook states itself: 0.432 million tonnes and 28,326 million pkm in 2024."""
    with sources.fetch(SOURCE).open(encoding="utf-8") as handle:
        rows = [row for row in csv.DictReader(handle) if row["year"] == "2024"]
    total = {
        measure: sum(float(row["value"]) for row in rows if row["measure"] == measure)
        for measure in ("emissions", "passenger_km")
    }
    assert total["emissions"] == pytest.approx(0.43231)
    assert total["passenger_km"] == 28_326


def test_published_register_follows_from_the_snapshot() -> None:
    text = (paths.WEB_DATA / build.EMISSIONS).read_text(encoding="utf-8")
    published = EmissionRegister.model_validate_json(text)
    assert published == emissions.register(SOURCE, sources.fetch(SOURCE))


def test_partial_build_changes_only_the_register(
    built: tuple[Path, object], fixture_profile: build.Profile, tmp_path: Path
) -> None:
    copy = tmp_path / "copy"
    shutil.copytree(built[0], copy)
    # As before this release: neither the file nor its source is known.
    document = json.loads((copy / "catalog.json").read_text())
    document["artifacts"] = [a for a in document["artifacts"] if a["path"] != build.EMISSIONS]
    document["datasets"] = [d for d in document["datasets"] if d["id"] != emissions.ENERGY]
    (copy / build.EMISSIONS).unlink()
    (copy / "catalog.json").write_text(json.dumps(document))

    assert build.run_emissions(replace(fixture_profile, output=copy)) == built[1]
    assert build.verify(copy) == built[1]
