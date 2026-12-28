"""Repository locations used by the pipeline."""

from pathlib import Path

REPO = Path(__file__).resolve().parents[4]
MANIFEST = REPO / "data" / "manifests" / "sources.json"
RAW = REPO / "data" / "raw"
SNAPSHOTS = REPO / "data" / "snapshots"
FIXTURES = REPO / "data" / "fixtures"
WORK = REPO / "data" / "work"
REPORTS = REPO / "data" / "reports"
WEB_DATA = REPO / "apps" / "web" / "public" / "data"
FIXTURE_OUT = WORK / "fixture-out"
