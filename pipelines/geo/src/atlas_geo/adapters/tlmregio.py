"""swissTLMRegio → water, land cover, roads and place names."""

from pathlib import Path

import geopandas as gpd
import pandas as pd

from atlas_geo.geometry import read

# Source class → (road class, is ramp)
ROAD_CLASSES = {
    "Autobahn": ("motorway", False),
    "Autob_Ri": ("motorway", False),
    "Autobahn_Rampe": ("motorway", True),
    "Autob_Ri_Rampe": ("motorway", True),
    "Autostr": ("expressway", False),
    "Autostr_Rampe": ("expressway", True),
    "HauptStrAB6": ("main", False),
    "HauptStrAB4": ("main", False),
    "HauptStrAB_Rampe": ("main", True),
    "VerbindStr6": ("connecting", False),
    "VerbindStr4": ("connecting", False),
    "VerbindStr_Rampe": ("connecting", True),
}
LANDCOVER = {
    "Wald": "forest",
    "Gletscher": "glacier",
    "Fels": "rock",
    "Geroell": "scree",
    "Siedl": "settlement",
    "Stadtzentr": "settlement",
}
PLACES = {
    "HOrtschaft3": "city",
    "HOrtschaft2": "city",
    "HOrtschaft1": "town",
    "GOrtschaft": "village",
    "MOrtschaft": "hamlet",
    "HGipfel": "peak",
    "GGipfel": "peak",
    "Strassenpass": "pass",
}
_NO_NAME = frozenset({"N_A", "N_P", "UNK", ""})


def clean_name(value: str | None) -> str | None:
    """TLMRegio writes placeholders for missing names; those are absence, not names."""
    return None if not isinstance(value, str) or value.strip() in _NO_NAME else value.strip()


def _uuid(values: pd.Series) -> pd.Series:
    return values.str.strip("{}").str.lower()


def lakes(path: Path) -> gpd.GeoDataFrame:
    frame = read(path, "tlmregio_landcover_landcover", where="objval IN ('See', 'Stausee')")
    return gpd.GeoDataFrame(
        {
            "uuid": _uuid(frame["uuid"]),
            "name": frame["namn1"].map(clean_name),
            "alias": frame["namn2"].map(clean_name),
        },
        geometry=frame.geometry,
        crs=frame.crs,
    ).sort_values("uuid", ignore_index=True)


def landcover(path: Path) -> gpd.GeoDataFrame:
    kinds = ", ".join(f"'{kind}'" for kind in LANDCOVER)
    frame = read(path, "tlmregio_landcover_landcover", where=f"objval IN ({kinds})")
    frame["cover"] = frame["objval"].map(LANDCOVER)
    return frame.sort_values("uuid", ignore_index=True)[["cover", "geometry"]]


def rivers(path: Path) -> gpd.GeoDataFrame:
    """Open watercourses. Lake axes and underground sections are not visible rivers."""
    frame = read(path, "tlmregio_hydrography_flowingwater", where="objval = 'Fluss'")
    frame["name"] = frame["namn"].map(clean_name)
    frame["size"] = frame["klasse"].astype(int)
    return frame.sort_values("uuid", ignore_index=True)[["name", "size", "geometry"]]


def places(path: Path) -> gpd.GeoDataFrame:
    kinds = ", ".join(f"'{kind}'" for kind in PLACES)
    frame = read(path, "tlmregio_names_namedlocation", where=f"objval IN ({kinds})")
    frame["place"] = frame["objval"].map(PLACES)
    frame["name"] = frame["namn1"].map(clean_name)
    frame["elevation"] = frame["altitude"].astype(int)
    frame["major"] = frame["objval"].isin(["HOrtschaft3", "HGipfel"])
    frame = frame[frame["name"].notna()].sort_values("uuid", ignore_index=True)
    return frame[["place", "name", "elevation", "major", "geometry"]]


def roads(path: Path) -> gpd.GeoDataFrame:
    kinds = ", ".join(f"'{kind}'" for kind in ROAD_CLASSES)
    frame = read(path, "tlmregio_transportation_road", where=f"objval IN ({kinds})")
    frame["road_class"] = frame["objval"].map(lambda kind: ROAD_CLASSES[kind][0])
    frame["ramp"] = frame["objval"].map(lambda kind: ROAD_CLASSES[kind][1])
    frame["tunnel"] = frame["construct"] == "Tunnel"
    # `underconst` holds the expected opening year; zero means open.
    frame["open"] = frame["underconst"] == 0
    return frame[["uuid", "road_class", "ramp", "tunnel", "open", "geometry"]]


def road_numbers(path: Path) -> pd.DataFrame:
    """Swiss route numbers per road uuid. Bare main road numbers ("17") get the prefix `H`."""
    numbers = read(path, "tlmregio_transportation_roadnumber", read_geometry=False)
    numbers = numbers[
        (numbers["country"] == "CH")
        & numbers["roadtype"].isin(["FreewayRoadNumber", "MainRoadNumber"])
    ]
    names = numbers["namn"].astype(str)
    refs = names.where(~names.str[0].str.isdigit(), "H" + names)
    ref_by_uuid = dict(zip(numbers["uuid"], refs, strict=True))
    links = read(path, "tlmregio_transportation_rel_road_roadnumber", read_geometry=False)
    links = links[links["tlmregio_roadnumber_uuid"].isin(ref_by_uuid)]
    return pd.DataFrame(
        {
            "uuid": links["tlmregio_road_uuid"],
            "ref": links["tlmregio_roadnumber_uuid"].map(ref_by_uuid),
        }
    ).drop_duplicates()


def ship_routes(path: Path) -> gpd.GeoDataFrame:
    """Scheduled boat lines and car ferries, including those on neighbouring lakes."""
    frame = read(path, "tlmregio_transportation_ship")
    return frame.sort_values("uuid", ignore_index=True)[["uuid", "geometry"]]
