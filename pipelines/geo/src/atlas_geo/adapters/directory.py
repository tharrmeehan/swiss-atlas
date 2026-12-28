"""Tabular snapshots: official commune directory, multilingual labels, passenger counts."""

import re
from pathlib import Path

import geopandas as gpd
import pandas as pd

from atlas_geo.geometry import LV95, WGS84

_CANTON_PREFIX = re.compile(
    r"^(?:Kanton|Canton of(?: the)?|[Cc]anton(?: de la| des| de| du| di)?|[Cc]antone"
    r"|Chantun(?: da)?)(?: d'|\s+)"
)


def communes(path: Path) -> pd.DataFrame:
    """Communes with the canton number they belong to, following commune → district → canton.

    Historical codes are unique only within one level, so each step looks at its own level.
    """
    rows = pd.read_csv(path, dtype={"Parent": "Int64"})
    by_level = {level: group.set_index("HistoricalCode") for level, group in rows.groupby("Level")}
    selected = rows[rows["Level"] == 3]
    canton = selected["Parent"].map(by_level[2]["Parent"]).map(by_level[1]["BfsCode"])
    return pd.DataFrame(
        {
            "bfs": selected["BfsCode"].astype(int),
            "name": selected["Name"],
            "canton": canton.astype(int),
        }
    ).reset_index(drop=True)


def canton_codes(path: Path) -> pd.DataFrame:
    rows = pd.read_csv(path)
    rows = rows[rows["Level"] == 1]
    return pd.DataFrame(
        {
            "canton": rows["BfsCode"].astype(int),
            "code": rows["ShortName"],
            "names": rows["Name"].str.split(" / "),
        }
    ).reset_index(drop=True)


def aliases(path: Path) -> dict[str, list[str]]:
    """Labels by code: FSO commune number (`"261"`) or ISO canton code (`"CH-ZH"`)."""
    rows = pd.read_csv(path, dtype=str, keep_default_na=False)
    result: dict[str, list[str]] = {}
    for code, label in zip(rows["code"], rows["label"], strict=True):
        name = _CANTON_PREFIX.sub("", label) if code.startswith("CH-") else label
        names = result.setdefault(code, [])
        if name and name not in names:
            names.append(name)
    return result


def lake_labels(path: Path) -> gpd.GeoDataFrame:
    """Wikidata lakes as LV95 points with their recorded area and labels."""
    rows = pd.read_csv(path)
    return gpd.GeoDataFrame(
        rows[["item", "area_km2", "label"]],
        geometry=gpd.points_from_xy(rows["lon"], rows["lat"]),
        crs=WGS84,
    ).to_crs(LV95)


def passengers(path: Path) -> dict[int, tuple[int, int]]:
    """Latest published (passengers per day, year) by station number."""
    rows = pd.read_csv(path, sep=";", encoding="utf-8-sig").dropna(subset=["uic", "dtv_tjm_tgm"])
    rows = rows.sort_values("jahr_annee_anno").drop_duplicates("uic", keep="last")
    return {
        int(uic): (int(count), int(year))
        for uic, count, year in zip(
            rows["uic"], rows["dtv_tjm_tgm"], rows["jahr_annee_anno"], strict=True
        )
    }
