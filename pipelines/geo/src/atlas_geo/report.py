"""Collects counts and check results so nothing is dropped or repaired silently."""

import json
from collections import defaultdict
from pathlib import Path
from typing import Any


class ValidationError(RuntimeError):
    """A release gate for the data failed."""


class Report:
    def __init__(self) -> None:
        self.counts: dict[str, dict[str, Any]] = defaultdict(dict)
        self.checks: list[dict[str, Any]] = []

    def count(self, layer: str, **values: Any) -> None:
        self.counts[layer].update({key: _plain(value) for key, value in values.items()})

    def check(self, name: str, passed: bool, detail: str) -> None:
        self.checks.append({"name": name, "passed": bool(passed), "detail": detail})

    def merge(self, document: dict[str, Any]) -> None:
        """Take over what another report has written."""
        for layer, values in document["counts"].items():
            self.counts[layer].update(values)
        self.checks += document["checks"]

    def raise_on_failure(self) -> None:
        failed = [check for check in self.checks if not check["passed"]]
        if failed:
            lines = "\n".join(f"  - {check['name']}: {check['detail']}" for check in failed)
            raise ValidationError(f"{len(failed)} data check(s) failed:\n{lines}")

    def write(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        document = {"counts": self.counts, "checks": self.checks}
        path.write_text(
            json.dumps(document, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )


def _plain(value: Any) -> Any:
    """Turn numpy scalars into Python numbers."""
    return value.item() if hasattr(value, "item") else value
