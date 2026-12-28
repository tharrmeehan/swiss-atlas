import hashlib
import json
from pathlib import Path

import httpx
import pytest

from atlas_geo import paths, sources
from atlas_geo.contracts import Source

BODY = b"geodata"


def make_source(body: bytes = BODY, *, rolling: bool = False) -> Source:
    template = sources.load_manifest()["bav.schienennetz"]
    return template.model_copy(
        update={"sha256": hashlib.sha256(body).hexdigest(), "path": "x.gpkg", "rolling": rolling}
    )


def respond(content: bytes, status: int = 200) -> httpx.MockTransport:
    return httpx.MockTransport(lambda request: httpx.Response(status, content=content))


def test_download_is_verified_and_reused(tmp_path: Path) -> None:
    path = sources.fetch(make_source(), tmp_path, respond(BODY))
    assert path.read_bytes() == BODY

    def fail(request: httpx.Request) -> httpx.Response:
        raise AssertionError("a verified file must not be downloaded again")

    assert sources.fetch(make_source(), tmp_path, httpx.MockTransport(fail)) == path


def test_changed_edition_is_rejected_and_not_kept(tmp_path: Path) -> None:
    with pytest.raises(sources.SourceError, match="repin"):
        sources.fetch(make_source(rolling=True), tmp_path, respond(b"new edition"))
    assert list(tmp_path.iterdir()) == []


def test_interrupted_download_leaves_nothing_behind(tmp_path: Path) -> None:
    class Broken(httpx.SyncByteStream):
        def __iter__(self):  # type: ignore[no-untyped-def]
            yield BODY[:3]
            raise httpx.ReadError("connection lost")

    transport = httpx.MockTransport(lambda request: httpx.Response(200, stream=Broken()))
    with pytest.raises(sources.SourceError, match="connection lost"):
        sources.fetch(make_source(), tmp_path, transport)
    assert list(tmp_path.iterdir()) == []

    assert sources.fetch(make_source(), tmp_path, respond(BODY)).read_bytes() == BODY


def test_http_error_is_reported(tmp_path: Path) -> None:
    with pytest.raises(sources.SourceError, match="404"):
        sources.fetch(make_source(), tmp_path, respond(b"", status=404))


def test_damaged_local_copy_is_rejected(tmp_path: Path) -> None:
    (tmp_path / "x.gpkg").write_bytes(b"damaged")
    with pytest.raises(sources.SourceError, match="not the pinned edition"):
        sources.fetch(make_source(), tmp_path)


def test_repin_keeps_the_previous_edition(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The publisher overwrites rolling files, so the local copy may be the last one."""
    old = make_source(rolling=True)
    manifest = tmp_path / "sources.json"
    entry = old.model_dump(by_alias=True)
    manifest.write_text(json.dumps({"schemaVersion": "1.0", "sources": [entry]}), encoding="utf-8")
    raw = tmp_path / "raw"
    raw.mkdir()
    (raw / old.path).write_bytes(BODY)
    monkeypatch.setattr(paths, "RAW", raw)
    monkeypatch.setattr(sources, "_download", lambda _id, _url, target: target.write_bytes(b"new"))

    pinned = sources.repin(old.id, "2027-01-03", "2027-01-04", manifest)

    assert pinned.sha256 == hashlib.sha256(b"new").hexdigest()
    assert sources.load_manifest(manifest)[old.id].reference_date == "2027-01-03"
    assert (raw / old.path).read_bytes() == b"new"
    assert (raw / f"{old.sha256[:12]}-{old.path}").read_bytes() == BODY


def test_vendored_snapshots_match_the_manifest() -> None:
    for source in sources.load_manifest().values():
        if source.kind == "vendored":
            sources.fetch(source)


def test_every_source_permits_redistribution() -> None:
    """The repository publishes derived artifacts, so a restricted source must not slip in."""
    assert all(s.redistribution == "permitted" for s in sources.load_manifest().values())
