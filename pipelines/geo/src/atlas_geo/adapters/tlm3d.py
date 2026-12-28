"""swissTLM3D → roads a bus can use, and cableways. swissTLM3D stores codes, not names."""

import datetime as dt
from pathlib import Path

import geopandas as gpd
import pandas as pd

from atlas_geo.geometry import read

ROADS = "TLM_STRASSE"
CABLEWAYS = "TLM_UEBRIGE_BAHN"
RAILWAYS = "TLM_EISENBAHN"

COLUMNS = [
    "UUID",
    "OBJEKTART",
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
