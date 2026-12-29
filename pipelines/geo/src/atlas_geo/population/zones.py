"""The places of the model: communes, and names for places the sources do not give."""

from dataclasses import dataclass
from typing import Any

import geopandas as gpd
import numpy as np
import shapely

from atlas_geo.population.config import Assumptions
from atlas_geo.report import Report

# Mean distance between two random points in a disc, as a share of its radius.
_DISC = 128 / (45 * np.pi)
CANTONS = 26


@dataclass(frozen=True)
class Zones:
    """Communes 0…n-1, then "a commune in canton k the source does not name", then "outside"."""

    bfs: Any
    canton: Any
    canton_code: list[str]
    residents: Any
    centre: Any  # [commune, 2], LV95
    distance: Any  # [commune, commune], km along the way, estimated

    @property
    def communes(self) -> int:
        return len(self.bfs)

    @property
    def outside(self) -> int:
        return self.communes + CANTONS

    def unnamed(self, canton: Any) -> Any:
        return self.communes + np.asarray(canton) - 1


def build(
    municipalities: gpd.GeoDataFrame,
    canton_code: dict[int, str],
    settlement: gpd.GeoDataFrame,
    assumptions: Assumptions,
    report: Report,
) -> Zones:
    """Distances run between the centres of built-up areas, not between centres of territories.

    A mountain commune can reach over glaciers; its centre of area says nothing about where people
    live.
    """
    frame = municipalities.sort_values("bfs", ignore_index=True)
    geometry = frame.geometry.values
    built = settlement.geometry.values
    commune, piece = shapely.STRtree(built).query(geometry, predicate="intersects")
    parts = shapely.intersection(geometry[commune], built[piece])
    area = shapely.area(parts)
    centroid = shapely.get_coordinates(shapely.centroid(parts))
    # A polygon that only touches the border gives an empty or flat part without a centre.
    solid = area > 0
    commune, area, centroid = commune[solid], area[solid], centroid[solid]

    count = len(frame)
    total = np.bincount(commune, area, count)
    centre = np.column_stack([np.bincount(commune, area * centroid[:, i], count) for i in (0, 1)])
    known = total > 0
    fallback = shapely.get_coordinates(shapely.point_on_surface(geometry))
    centre = np.where(known[:, None], centre / np.where(known, total, 1)[:, None], fallback)

    straight = np.hypot(*(centre[:, None, :] - centre[None, :, :]).transpose(2, 0, 1)) / 1000
    radius = np.sqrt(np.maximum(total / 1e6, assumptions.minimum_settlement_km2) / np.pi)
    np.fill_diagonal(straight, _DISC * radius)
    report.count("population_zones", communes=count, without_built_up_area=int((~known).sum()))
    return Zones(
        bfs=frame["bfs"].to_numpy(),
        canton=frame["canton"].to_numpy(),
        canton_code=[canton_code[int(number)] for number in frame["canton"]],
        residents=frame["population"].to_numpy().astype(int),
        centre=centre,
        distance=straight * assumptions.detour,
    )
