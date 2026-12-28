from dataclasses import replace
from pathlib import Path

import pytest

from atlas_geo import build
from atlas_geo.contracts import Catalog


@pytest.fixture(scope="session")
def fixture_profile(tmp_path_factory: pytest.TempPathFactory) -> build.Profile:
    root = tmp_path_factory.mktemp("fixture-build")
    return replace(
        build.FIXTURE, output=root / "out", work=root / "work", report=root / "report.json"
    )


@pytest.fixture(scope="session")
def built(fixture_profile: build.Profile) -> tuple[Path, Catalog]:
    """The complete pipeline, run offline on the committed extracts."""
    return fixture_profile.output, build.run(fixture_profile)
