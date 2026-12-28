"""FOT railway network and public transport stops."""

from pathlib import Path
from typing import Any

import geopandas as gpd
import pandas as pd
import shapely

from atlas_geo.geometry import read

MODES = {
    "Zug": "train",
    "Zahnradbahn": "rack railway",
    "Metro": "metro",
    "Tram": "tram",
    "Bus": "bus",
    "Schiff": "boat",
    "Standseilbahn": "funicular",
    "Kabinenbahn": "cable car",
    "Sesselbahn": "chairlift",
    "Aufzug": "lift",
}
RAIL_MODES = frozenset({"train", "rack railway", "metro"})
STOP_TYPES = frozenset({"Haltestelle", "Haltestelle und Bedienpunkt"})

GAUGES = {
    "mm1435": "1435 mm",
    "mm1000": "1000 mm",
    "mm1200": "1200 mm",
    "mm800": "800 mm",
    "mm600": "600 mm",
    "mm1000_1435": "1000 and 1435 mm",
}
ELECTRIFICATION = {
    "Wechselstrom_16_7Hz": "AC 16.7 Hz",
    "Wechselstrom_50Hz": "AC 50 Hz",
    "Gleichstrom": "DC",
    "Drehstrom": "three-phase AC",
    "Wechselstrom_16_7Hz_Gleichstrom": "AC 16.7 Hz and DC",
    "Wechselstrom_16_7Hz_50Hz": "AC 16.7 and 50 Hz",
    "nicht_elektrifiziert": "not electrified",
}


def parse_modes(value: str | None) -> list[str]:
    """Translate `"Bus / Tram"`. A new source value fails loudly instead of vanishing."""
    if not isinstance(value, str) or not value.strip():
        return []
    return [MODES[part.strip()] for part in value.split("/")]


def operating_points(path: Path) -> gpd.GeoDataFrame:
    frame = read(path, "Betriebspunkt")
    result = frame.rename(
        columns={
            "Nummer": "number",
            "Name": "name",
            "Abkuerzung": "code",
            "Betriebspunkttyp_Bezeichnung": "type",
            "Gemeinde_Nummer": "bfs",
            "Gemeinde_Name": "municipality",
            "Transportunternehmen_Nummer": "operator_number",
            "Gueltigkeit_BeginnGueltigkeit": "valid_from",
            "Gueltigkeit_EndeGueltigkeit": "valid_to",
            "xtf_id": "source_id",
        }
    )
    result["modes"] = [parse_modes(value) for value in frame["Verkehrsmittel_Bezeichnung"]]
    return result.sort_values("number").reset_index(drop=True)


def operators(path: Path) -> dict[str, str]:
    """Operator number → public name."""
    frame = read(path, "TransportunternehmenOeV", read_geometry=False)
    names = frame["Name_oeV"].where(frame["Name_oeV"].notna(), frame["Name_HR"])
    return {
        str(number): str(name)
        for number, name in zip(frame["Nummer"], names, strict=True)
        if pd.notna(number) and pd.notna(name)
    }


# A line end this far from its named node means the source references the wrong node.
NODE_MISMATCH_M = 1000.0


def rail_segments(path: Path) -> gpd.GeoDataFrame:
    """Network segments. Unknown gauge or electrification codes raise instead of vanishing.

    `from_offset_m` and `to_offset_m` tell how far the line is from the node it claims to reach.
    """
    nodes = read(path, "Netzknoten").set_index("interlis_oid")
    frame = read(path, "Netzsegment")
    names = nodes["Betriebspunkt_Name"]
    numbers = nodes["Betriebspunkt_Nummer"]

    def offset(reference: str) -> Any:
        """Distance to the nearer line end, because some lines run against their node order."""
        node = frame[reference].map(nodes.geometry).to_numpy(dtype=object)
        return shapely.distance(shapely.boundary(frame.geometry.values), node)

    return (
        gpd.GeoDataFrame(
            {
                "source_id": frame["interlis_oid"],
                "operator_code": frame["Infrastrukturbetr_TUAbkuerzung"],
                "operator_number": frame["Infrastrukturbetr_TUNummer"].astype(str),
                "gauge": [GAUGES[value] for value in frame["Spurweite"]],
                "electrification": [ELECTRIFICATION[v] for v in frame["Elektrifizierung"]],
                "tracks": frame["AnzahlStreckengleise"].astype(int),
                "from_name": frame["rAnfangsknoten"].map(names),
                "to_name": frame["rEndknoten"].map(names),
                "from_number": frame["rAnfangsknoten"].map(numbers),
                "to_number": frame["rEndknoten"].map(numbers),
                "from_offset_m": offset("rAnfangsknoten"),
                "to_offset_m": offset("rEndknoten"),
            },
            geometry=frame.geometry,
            crs=frame.crs,
        )
        .sort_values("source_id")
        .reset_index(drop=True)
    )


def rail_nodes(path: Path) -> gpd.GeoDataFrame:
    """Operating points of the rail network with their official number."""
    frame = read(path, "Netzknoten")
    return gpd.GeoDataFrame(
        {"number": frame["Betriebspunkt_Nummer"].astype(int)},
        geometry=shapely.point_on_surface(frame.geometry.values),
        crs=frame.crs,
    ).sort_values("number", ignore_index=True)
