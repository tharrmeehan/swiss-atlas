"""swissTLM3D → streets and paths, roads a bus can use, cableways, buildings and schools.

swissTLM3D stores codes, not names. Their meaning is in the object catalogue of the edition:
https://www.swisstopo.admin.ch/dam/de/sd-web/A3kQ2dAgenqG/2026-02%20swissTLM3D%202.4%20OK-DE.pdf
"""

import datetime as dt
from pathlib import Path
from typing import Any

import geopandas as gpd
import pandas as pd
import shapely

from atlas_geo.geometry import read

ROADS = "TLM_STRASSE"
CABLEWAYS = "TLM_UEBRIGE_BAHN"
RAILWAYS = "TLM_EISENBAHN"
BUILDINGS = "TLM_GEBAEUDE_FOOTPRINT"
AREAS = "TLM_NUTZUNGSAREAL"
SCHOOLS = "TLM_SCHULE"
SCHOOL_LINKS = "TLM_NUTZUNGSAREAL_SCHULE"
ROUTES = "TLM_STRASSENROUTE"
ROUTE_LINKS = "TLM_STRASSENROUTE_STRASSE"

COLUMNS = [
    "UUID",
    "OBJEKTART",
    "KUNSTBAUTE",
    "WANDERWEGE",
    "BELAGSART",
    "STUFE",
    "VERKEHRSBEDEUTUNG",
    "STRASSENNAME",
    "VERKEHRSBESCHRAENKUNG",
    "EROEFFNUNGSDATUM",
    "STANDSEILBAHN",
    "AUSSER_BETRIEB",
    "BETRIEBSBAHN",
]

# Object type → speed in km/h a bus roughly reaches there. It ranks alternatives, nothing else.
# Paths under 3 m, climbing routes, ferries and car trains are left out.
ROAD_SPEED = {
    2: 85,  # Autobahn
    21: 75,  # Autostrasse
    0: 50,  # Ausfahrt
    1: 50,  # Einfahrt
    4: 45,  # Verbindung
    8: 50,  # 10m Strasse
    20: 50,  # 8m Strasse
    9: 45,  # 6m Strasse
    10: 32,  # 4m Strasse
    11: 20,  # 3m Strasse
    3: 25,  # Raststaette
    5: 20,  # Zufahrt
    6: 15,  # Dienstzufahrt
    12: 25,  # Platz
    19: 40,  # Markierte Spur
    23: 30,  # Provisorium
}
CLOSED = 2000
# Everything but "none" and "unknown" slows the ranking: buses may pass, but rarely by choice.
UNRESTRICTED = frozenset({100, 999997, 999998})
RESTRICTED_FACTOR = 0.6

# Cable car, gondola, chairlift, lift. Goods ropeways, drag lifts and conveyors carry nobody here.
CABLEWAY_TYPES = (0, 1, 2, 7)
TRUE = 2
# Normal gauge, narrow gauge, both. Nearly all narrow-gauge track in Switzerland is metre gauge.
TRACK_GAUGE = {0: "1435 mm", 2: "1000 mm", 4: "1000 and 1435 mm"}


def roads(path: Path, layer_day: dt.date) -> gpd.GeoDataFrame:
    """Roads open on a day, with the speed used to rank them."""
    kinds = ", ".join(str(kind) for kind in ROAD_SPEED)
    frame = read(
        path,
        ROADS,
        columns=["OBJEKTART", "VERKEHRSBESCHRAENKUNG", "EROEFFNUNGSDATUM", "UUID"],
        where=f"OBJEKTART IN ({kinds}) AND VERKEHRSBESCHRAENKUNG <> {CLOSED}",
    )
    opening = pd.to_datetime(frame["EROEFFNUNGSDATUM"], utc=True)
    frame = frame[opening.isna() | (opening <= pd.Timestamp(layer_day, tz="UTC"))]
    speed = frame["OBJEKTART"].map(ROAD_SPEED).astype(float)
    free = frame["VERKEHRSBESCHRAENKUNG"].isin(UNRESTRICTED)
    return gpd.GeoDataFrame(
        {"uuid": frame["UUID"], "speed_kmh": speed.where(free, speed * RESTRICTED_FACTOR)},
        geometry=frame.geometry,
        crs=frame.crs,
    ).sort_values("uuid", ignore_index=True)


def tracks(path: Path) -> gpd.GeoDataFrame:
    """Rail, tram and metro tracks in public use, one line per track."""
    kinds = ", ".join(str(kind) for kind in TRACK_GAUGE)
    frame = read(
        path,
        RAILWAYS,
        # GDAL cannot filter by a column that is not read.
        columns=["UUID", "OBJEKTART", "STANDSEILBAHN", "AUSSER_BETRIEB", "BETRIEBSBAHN"],
        where=f"OBJEKTART IN ({kinds}) AND STANDSEILBAHN <> {TRUE} AND AUSSER_BETRIEB <> {TRUE} "
        f"AND BETRIEBSBAHN <> {TRUE}",
    )
    frame["gauge"] = frame["OBJEKTART"].map(TRACK_GAUGE)
    frame = frame.rename(columns={"UUID": "uuid"}).sort_values("uuid", ignore_index=True)
    return frame[["uuid", "gauge", "geometry"]]


def cableways(path: Path) -> gpd.GeoDataFrame:
    """Aerial cableways, lifts and funiculars."""
    kinds = ", ".join(str(kind) for kind in CABLEWAY_TYPES)
    aerial = read(path, CABLEWAYS, columns=["UUID", "OBJEKTART"], where=f"OBJEKTART IN ({kinds})")
    funicular = read(
        path, RAILWAYS, columns=["UUID", "STANDSEILBAHN"], where=f"STANDSEILBAHN = {TRUE}"
    )
    frame = pd.concat([aerial, funicular], ignore_index=True).rename(columns={"UUID": "uuid"})
    return frame.sort_values("uuid", ignore_index=True)[["uuid", "geometry"]]


# --- streets and paths --------------------------------------------------------------------------

# Object type → kind. Widths are those of the object catalogue.
STREET_KINDS = {
    2: "motorway",
    21: "expressway",
    0: "ramp",
    1: "ramp",
    5: "ramp",
    3: "service",  # inside motorway service areas
    6: "service",  # only for maintenance and rescue
    8: "wide",  # over 10.2 m
    20: "wide",  # 8.2 to 10.2 m
    9: "medium",  # 6.2 to 8.2 m
    10: "street",  # 4.2 to 6.2 m
    11: "narrow",  # 2.8 to 4.2 m
    12: "square",  # axis across a square or car park, its place is not exact
    4: "connector",  # virtual link between two axes that do not cross
    15: "track",  # 1.8 to 2.8 m
    16: "path",  # under 1.8 m
    18: "track",  # piece without connection to the network
    17: "path",  # the same
    19: "unmarked",  # carries a signposted route, but no path is visible
    23: "provisional",  # reported by a canton, not yet identified on aerial images
    22: "via_ferrata",
    13: "car_train",
    14: "car_ferry",
}
NOT_RECORDED = frozenset({999997, 999998})
STRUCTURES = {
    100: None,
    200: "bridge",
    300: "bridge",
    400: "bridge",
    450: "bridge",
    600: "bridge",
    500: "dam",
    800: "dam",
    700: "gallery",
    900: "stairs",
    1000: "tunnel",
    1100: "underpass",
    1200: "underpass",
    1300: "ford",
    1400: "building",
}
RESTRICTIONS = {
    100: "none",
    200: "no vehicles",
    300: "footpath",
    400: "pedestrian zone",
    500: "toll",
    600: "climbing",
    700: "no lorries",
    800: "military",
    900: "cycle path",
    1000: "cycle path and footpath",
    1100: "bridleway",
    1200: "bridleway and footpath",
    1300: "race track",
    1400: "tank track",
    1500: "traffic calmed",
    1600: "test track",
    1700: "closed in winter",
    1800: "by time",
    1900: "general",
    2000: "closed",
}
HIKING = {0: "hiking", 1: "mountain", 2: "alpine", 3: "other"}
SURFACES = {100: "hard", 200: "natural"}
IMPORTANCE = {100: "motorway", 200: "through", 300: "link"}
# Motorways of the federation and the cantons, and main roads with a posted number.
_NUMBERED = {2: "", 3: "", 5: "H"}


def streets(path: Path, day: dt.date, **options: Any) -> gpd.GeoDataFrame:
    """Every street and path open on a day, in words. Values the source leaves out are None."""
    frame = read(
        path,
        ROADS,
        columns=[
            "UUID",
            "OBJEKTART",
            "KUNSTBAUTE",
            "WANDERWEGE",
            "BELAGSART",
            "VERKEHRSBEDEUTUNG",
            "VERKEHRSBESCHRAENKUNG",
            "EROEFFNUNGSDATUM",
            "STRASSENNAME",
        ],
        **options,
    )
    opening = pd.to_datetime(frame["EROEFFNUNGSDATUM"], utc=True)
    frame = frame[opening.isna() | (opening <= pd.Timestamp(day, tz="UTC"))]
    return gpd.GeoDataFrame(
        {
            "uuid": frame["UUID"].str.strip("{}").str.lower(),
            "kind": _named(frame["OBJEKTART"], STREET_KINDS),
            "structure": _named(frame["KUNSTBAUTE"], STRUCTURES),
            "restriction": _named(frame["VERKEHRSBESCHRAENKUNG"], RESTRICTIONS),
            "hiking": _named(frame["WANDERWEGE"], HIKING),
            "surface": _named(frame["BELAGSART"], SURFACES),
            "importance": _named(frame["VERKEHRSBEDEUTUNG"], IMPORTANCE),
            "name": frame["STRASSENNAME"].where(frame["STRASSENNAME"].notna(), None),
        },
        geometry=frame.geometry,
        crs=frame.crs,
    ).sort_values("uuid", ignore_index=True)


def _named(codes: pd.Series, names: dict[int, Any]) -> pd.Series:
    """Codes in words. An unknown code is an error, so a new edition cannot lose a class."""
    known = codes.dropna().astype(int)
    unknown = set(known.unique()) - set(names) - NOT_RECORDED
    if unknown:
        raise KeyError(f"{codes.name} has codes that are not in the catalogue: {sorted(unknown)}")
    named = known.map(lambda code: names.get(code)).reindex(codes.index)
    return named.astype(object).where(named.notna(), None)


def road_refs(path: Path) -> pd.Series:
    """Numbers of motorways and main roads per street uuid, written as in `tlmregio`."""
    routes = read(path, ROUTES, read_geometry=False)
    routes = routes[routes["OBJEKTART"].isin(_NUMBERED) & routes["ROUTENNUMMER"].notna()]
    ref = dict(
        zip(
            routes["UUID"],
            routes["OBJEKTART"].map(_NUMBERED) + routes["ROUTENNUMMER"].astype(str).str.strip(),
            strict=True,
        )
    )
    links = read(path, ROUTE_LINKS, read_geometry=False)
    links = links[links["TLM_STRASSENROUTE_UUID"].isin(ref)]
    return pd.Series(
        links["TLM_STRASSENROUTE_UUID"].map(ref).to_numpy(),
        index=links["TLM_STRASSE_UUID"].str.strip("{}").str.lower(),
        name="ref",
    )


# --- where people live and learn ----------------------------------------------------------------

# Buildings above ground without a special use, and high-rises.
_ORDINARY_BUILDINGS = (0, 2)
# Nobody lives or shops on these: sewage works, landfill, power station, cemetery, incinerator,
# quarry, prison, substation, training ground.
_CLOSED_AREAS = (0, 4, 5, 6, 9, 10, 13, 23, 25)
_SCHOOL_AREA = 19
# ISCED 1997 levels of kindergarten, primary and lower secondary school.
_COMPULSORY = frozenset({500, 600, 700})


def buildings(path: Path, area: Any) -> Any:
    """Centres of ordinary buildings in an area."""
    kinds = ", ".join(str(kind) for kind in _ORDINARY_BUILDINGS)
    frame = read(
        path,
        BUILDINGS,
        columns=["OBJEKTART", "NUTZUNG"],
        where=f"OBJEKTART IN ({kinds}) AND NUTZUNG IS NULL",
        bbox=area.bounds,
    )
    centres = shapely.centroid(frame.geometry.values)
    return centres[shapely.intersects(area, centres)]


def closed_areas(path: Path, area: Any) -> Any:
    kinds = ", ".join(str(kind) for kind in _CLOSED_AREAS)
    frame = read(
        path, AREAS, columns=["OBJEKTART"], where=f"OBJEKTART IN ({kinds})", bbox=area.bounds
    )
    return frame.geometry.values


def school_areas(path: Path, area: Any) -> gpd.GeoDataFrame:
    """School grounds in an area, and whether compulsory or later education takes place there.

    Grounds without a linked school have neither, because their level is not published.
    """
    frame = read(
        path,
        AREAS,
        columns=["UUID", "OBJEKTART"],
        where=f"OBJEKTART = {_SCHOOL_AREA}",
        bbox=area.bounds,
    )
    frame = frame[shapely.intersects(area, frame.geometry.values)]
    schools = read(path, SCHOOLS, read_geometry=False, columns=["UUID", "ISCED_STUFE"])
    level = schools.set_index("UUID")["ISCED_STUFE"]
    level = level[~level.isin(NOT_RECORDED)]
    links = read(path, SCHOOL_LINKS, read_geometry=False)
    links = links[links["TLM_SCHULE_UUID"].isin(level.index)]
    compulsory = links["TLM_SCHULE_UUID"].map(level).isin(_COMPULSORY)
    ground = links["TLM_NUTZUNGSAREAL_UUID"]
    return gpd.GeoDataFrame(
        {
            "uuid": frame["UUID"],
            "compulsory": frame["UUID"].isin(ground[compulsory]),
            "later": frame["UUID"].isin(ground[~compulsory]),
        },
        geometry=frame.geometry,
        crs=frame.crs,
    ).sort_values("uuid", ignore_index=True)
