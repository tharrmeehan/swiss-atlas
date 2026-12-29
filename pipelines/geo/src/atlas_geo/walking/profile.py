"""Which streets and paths an ordinary walk may use.

The source does not record pavements, crossings, rights of way or barriers for people on foot.
Where it leaves doubt, a line is left out rather than let in. Cars need a profile of their own:
nothing here says anything about one-way streets, turns or speeds.
"""

from typing import Any

import geopandas as gpd
import numpy as np

from atlas_geo.walking.config import Assumptions

_MOTORWAY = frozenset({"motorway", "expressway", "ramp", "service"})
_NOT_WALKABLE = frozenset({"via_ferrata", "car_train", "car_ferry", "unmarked", "provisional"})
_WALKABLE = frozenset(
    {"wide", "medium", "street", "narrow", "square", "connector", "track", "path"}
)
_PATHS = frozenset({"track", "path"})
# Bans and rules for vehicles do not concern people on foot.
_OPEN = frozenset(
    {
        "none",
        "no vehicles",
        "footpath",
        "pedestrian zone",
        "no lorries",
        "toll",
        "cycle path and footpath",
        "bridleway and footpath",
        "traffic calmed",
        "general",
    }
)
# The source never records a restriction for these.
_WITHOUT_RESTRICTION = frozenset({"connector"})
_LARGE = frozenset({"wide", "medium"})


def refusal(streets: gpd.GeoDataFrame) -> Any:
    """Why a line is not part of the network, or an empty text. The first reason counts."""
    kind, restriction = streets["kind"], streets["restriction"]
    unknown = set(kind) - _MOTORWAY - _NOT_WALKABLE - _WALKABLE
    if unknown:
        raise KeyError(f"no walking rule for {sorted(unknown)}")
    path = kind.isin(_PATHS)
    return np.select(
        [
            kind.isin(_MOTORWAY) | (streets["importance"] == "motorway"),
            kind.isin(_NOT_WALKABLE),
            restriction.isna() & ~kind.isin(_WITHOUT_RESTRICTION),
            restriction.notna() & ~restriction.isin(_OPEN),
            (streets["structure"] == "tunnel") & ~path,
            streets["structure"] == "ford",
            path & streets["hiking"].isin(["mountain", "alpine"]),
        ],
        [
            "motorway network",
            "not a street or path",
            "access not recorded",
            "access restricted",
            "road tunnel",
            "ford",
            "mountain trail",
        ],
        default="",
    )


def weight(streets: gpd.GeoDataFrame, assumptions: Assumptions) -> Any:
    """Cost per metre. Quiet streets and paths are preferred to large roads."""
    large = streets["kind"].isin(_LARGE) | streets["importance"].notna()
    return np.where(large, assumptions.large_road_factor, 1.0)
