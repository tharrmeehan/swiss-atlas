"""Writes tile layers and runs tippecanoe."""

import json
import subprocess
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import geopandas as gpd
import shapely

from atlas_geo.geometry import to_wgs84

MIN_ZOOM = 5
MAX_ZOOM = 12


@dataclass(frozen=True)
class TileLayer:
    id: str
    frame: gpd.GeoDataFrame
    dataset_ids: list[str]
    transformations: list[str]
    min_zoom: Callable[[Any], int] | int = MIN_ZOOM
    # Give every feature its row as a number, so that the map can highlight a single one.
    numbered: bool = False


def _write(layer: TileLayer, path: Path, max_zoom: int) -> int:
    """Write newline-delimited GeoJSON in WGS84. Returns the lowest zoom any feature uses."""
    frame = to_wgs84(layer.frame)
    columns = [column for column in frame.columns if column != frame.geometry.name]
    geometries = shapely.to_geojson(shapely.set_precision(frame.geometry.values, 1e-7))
    lowest = max_zoom
    with path.open("w", encoding="utf-8") as out:
        rows = zip(frame[columns].itertuples(index=False), geometries, strict=True)
        for number, (row, geometry) in enumerate(rows):
            zoom = layer.min_zoom if isinstance(layer.min_zoom, int) else layer.min_zoom(row)
            lowest = min(lowest, zoom)
            properties = {
                key: value
                for key, value in zip(columns, row, strict=True)
                if value is not None and value == value
            }
            encoded = json.dumps(properties, ensure_ascii=False, default=_scalar)
            identifier = f'"id":{number},' if layer.numbered else ""
            # The geometry is already JSON text; splicing it in avoids parsing it again.
            out.write(
                f'{{"type":"Feature",{identifier}"tippecanoe":{{"minzoom":{zoom}}},'
                f'"properties":{encoded},"geometry":{geometry}}}\n'
            )
    return lowest


def _scalar(value: Any) -> Any:
    """Convert numpy scalars, which `json` does not know."""
    return value.item()


def build(
    name: str,
    layers: list[TileLayer],
    work: Path,
    target: Path,
    *,
    min_zoom: int = MIN_ZOOM,
    max_zoom: int = MAX_ZOOM,
) -> dict[str, int]:
    """Build one PMTiles archive. Returns the lowest zoom of each layer.

    No drop option is set: tippecanoe stops with an error when a tile is too large, instead of
    thinning features behind our back.
    """
    work.mkdir(parents=True, exist_ok=True)
    target.parent.mkdir(parents=True, exist_ok=True)
    lowest = {}
    arguments = []
    for layer in layers:
        path = work / f"{layer.id}.geojsonl"
        lowest[layer.id] = _write(layer, path, max_zoom)
        arguments += ["-L", f"{layer.id}:{path.name}"]
    output = work / target.name
    command = [
        "tippecanoe",
        "--quiet",
        "--force",
        f"--output={output.name}",
        f"--name={name}",
        "--description=Swiss Atlas",
        f"--minimum-zoom={min_zoom}",
        f"--maximum-zoom={max_zoom}",
        "--drop-rate=1",
        "--no-feature-limit",
        "--no-simplification-of-shared-nodes",
        "--preserve-input-order",
        *arguments,
    ]
    result = subprocess.run(command, cwd=work, capture_output=True, text=True, check=False)
    if result.returncode != 0:
        raise RuntimeError(f"tippecanoe failed for {name}:\n{result.stderr.strip()}")
    output.replace(target)
    return lowest
