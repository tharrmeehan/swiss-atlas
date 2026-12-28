"""swissBOUNDARIES3D → territories, canton and country figures."""

from pathlib import Path

import geopandas as gpd
import pandas as pd

from atlas_geo.geometry import read

_TERRITORY = {
    "bfs_nummer": "bfs",
    "kantonsnummer": "canton",
    "name": "name",
    "gem_flaeche": "area_ha",
    "see_flaeche": "lake_ha",
    "einwohnerzahl": "population",
    "objektart": "type",
    "uuid": "uuid",
    "geometry": "geometry",
}


def territories(path: Path) -> gpd.GeoDataFrame:
    """Every Swiss territory: communes, cantonal lake areas and shared commune land.

    `is_municipality` is true only for communes. The rest completes the coverage, so cantons and
    the country have no holes where a lake belongs to no commune.
    """
    frame = read(path, "tlm_hoheitsgebiet")
    frame = frame[frame["icc"] == "CH"].rename(columns=_TERRITORY)[list(_TERRITORY.values())]
    frame["bfs"] = frame["bfs"].astype(int)
    frame["canton"] = frame["canton"].astype(int)
    frame["is_municipality"] = frame["type"] == "Gemeindegebiet"
    return frame.sort_values("bfs").reset_index(drop=True)


def cantons(path: Path) -> pd.DataFrame:
    frame = read(path, "tlm_kantonsgebiet", read_geometry=False)
    frame = frame[frame["icc"] == "CH"]
    return (
        pd.DataFrame(
            {
                "canton": frame["kantonsnummer"].astype(int),
                "name": frame["name"],
                "area_ha": frame["kantonsflaeche"],
                "lake_ha": frame["see_flaeche"],
                "population": frame["einwohnerzahl"].astype(int),
                "uuid": frame["uuid"],
            }
        )
        .sort_values("canton")
        .reset_index(drop=True)
    )
