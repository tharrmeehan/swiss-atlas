"""Pinned source acquisition: atomic downloads, checksum verification, archive extraction."""

import hashlib
import json
import shutil
import zipfile
from pathlib import Path

import httpx

from atlas_geo import paths
from atlas_geo.contracts import Source, SourceManifest


class SourceError(RuntimeError):
    """A source is missing, damaged, or no longer matches its pinned checksum."""


def load_manifest(path: Path = paths.MANIFEST) -> dict[str, Source]:
    manifest = SourceManifest.model_validate_json(path.read_text(encoding="utf-8"))
    by_id = {source.id: source for source in manifest.sources}
    if len(by_id) != len(manifest.sources):
        raise SourceError(f"duplicate source ids in {path}")
    return by_id


def sha256(path: Path) -> str:
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def fetch(
    source: Source, raw_dir: Path = paths.RAW, transport: httpx.BaseTransport | None = None
) -> Path:
    """Return a verified local copy of a source, downloading it if necessary.

    A download is written to a `.part` file and only renamed after its checksum matches, so an
    interrupted run never leaves a file that a later run would trust.
    """
    if source.kind == "vendored":
        target = paths.SNAPSHOTS / source.path
        if not target.exists():
            raise SourceError(f"{source.id}: vendored snapshot {target} is missing")
        _verify(source, target)
        return target

    target = raw_dir / source.path
    if target.exists():
        if sha256(target) != source.sha256:
            raise SourceError(
                f"{source.id}: {target} is not the pinned edition of {source.version}. "
                "Move it away to download the pinned one."
            )
        return target

    raw_dir.mkdir(parents=True, exist_ok=True)
    partial = target.with_name(target.name + ".part")
    try:
        _download(source.id, source.url, partial, transport)
        _verify(source, partial)
        partial.replace(target)
    finally:
        partial.unlink(missing_ok=True)
    return target


def _download(
    source_id: str, url: str, target: Path, transport: httpx.BaseTransport | None = None
) -> None:
    try:
        with (
            httpx.Client(transport=transport, timeout=60, follow_redirects=True) as client,
            client.stream("GET", url) as response,
            target.open("wb") as out,
        ):
            response.raise_for_status()
            for chunk in response.iter_bytes(1 << 20):
                out.write(chunk)
    except httpx.HTTPError as error:
        raise SourceError(f"{source_id}: download failed: {error}") from error


def _verify(source: Source, path: Path) -> None:
    actual = sha256(path)
    if actual == source.sha256:
        return
    hint = (
        "The publisher replaces this file in place. Review the new edition, then run "
        f"`atlas-geo repin {source.id} --version YYYY-MM-DD`."
        if source.rolling
        else "The file is damaged or the publisher changed a fixed edition. Delete it and retry."
    )
    raise SourceError(
        f"{source.id}: checksum mismatch, expected {source.sha256[:12]}, got {actual[:12]}. {hint}"
    )


def open_member(source: Source, raw_dir: Path = paths.RAW) -> Path:
    """Return the readable dataset file, extracting it from its archive once."""
    archive = fetch(source, raw_dir)
    if source.member is None:
        return archive
    target = raw_dir / "extracted" / source.sha256[:12] / source.member
    if not target.exists():
        target.parent.mkdir(parents=True, exist_ok=True)
        partial = target.with_name(target.name + ".part")
        with (
            zipfile.ZipFile(archive) as bundle,
            bundle.open(source.member) as member,
            partial.open("wb") as out,
        ):
            shutil.copyfileobj(member, out)
        partial.replace(target)
    return target


def repin(
    source_id: str, version: str, retrieved_at: str, manifest: Path = paths.MANIFEST
) -> Source:
    """Download the current edition of a rolling source and pin its new checksum."""
    document = json.loads(manifest.read_text(encoding="utf-8"))
    entry = next((item for item in document["sources"] if item["id"] == source_id), None)
    if entry is None:
        raise SourceError(f"unknown source {source_id}")
    if entry["kind"] != "download" or not entry["rolling"]:
        raise SourceError(f"{source_id} is a fixed edition; edit {manifest.name} instead")
    target = paths.RAW / entry["path"]
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = target.with_name(target.name + ".part")
    try:
        _download(source_id, entry["url"], partial)
        if target.exists():
            # The publisher may not offer the old edition any more, so keep it for a way back.
            target.replace(target.with_name(f"{sha256(target)[:12]}-{target.name}"))
        partial.replace(target)
    finally:
        partial.unlink(missing_ok=True)
    entry.update(
        sha256=sha256(target),
        sizeBytes=target.stat().st_size,
        version=version,
        referenceDate=version,
        retrievedAt=retrieved_at,
    )
    manifest.write_text(json.dumps(document, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return Source.model_validate(entry)
