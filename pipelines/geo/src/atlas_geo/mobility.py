"""Prepares rail, stops and numbered roads."""

from collections.abc import Mapping
from typing import Any

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely

from atlas_geo.adapters.transport import NODE_MISMATCH_M, RAIL_MODES, STOP_TYPES
from atlas_geo.geometry import clip
from atlas_geo.report import Report

# Share of railway stations that must lie this close to the rail network.
ALIGNMENT_TOLERANCE_M = 50.0
ALIGNMENT_SHARE = 0.98


def stops(
    points: gpd.GeoDataFrame,
    municipalities: gpd.GeoDataFrame,
    country: Any,
    passengers: Mapping[int, tuple[int, int]],
    report: Report,
) -> gpd.GeoDataFrame:
    """Passenger stops inside Switzerland, linked to their commune by official number."""
    passenger = points[points["type"].isin(STOP_TYPES)]
    shapely.prepare(country)
    # Ferry piers may stand just outside the simplified shoreline, so trust the commune number too.
    known = passenger["bfs"].isin(municipalities["bfs"])
    inside = shapely.intersects(country, passenger.geometry.values)
    selected = passenger[known | inside].copy()
    selected["in_municipality"] = selected["bfs"].isin(municipalities["bfs"])
    selected["is_rail"] = [bool(RAIL_MODES.intersection(modes)) for modes in selected["modes"]]
    counts = selected["number"].map(passengers.get)
    selected["passengers"] = counts.where(counts.notna(), None)
    selected["rank"] = [
        _rank(value, rail) for value, rail in zip(counts, selected["is_rail"], strict=True)
    ]

    report.check(
        "stop numbers are unique",
        not selected["number"].duplicated().any(),
        f"{int(selected['number'].duplicated().sum())} duplicates",
    )
    report.count(
        "stop",
        source=len(points),
        output=len(selected),
        dropped_not_a_passenger_stop=len(points) - len(passenger),
        dropped_outside_switzerland=len(passenger) - len(selected),
        without_municipality=int((~selected["in_municipality"]).sum()),
        rail_stations=int(selected["is_rail"].sum()),
        passenger_counts_without_stop=len(set(passengers) - set(selected["number"])),
        rail_stations_with_passenger_count=int((selected["is_rail"] & counts.notna()).sum()),
    )
    _check_commune_link(selected, municipalities, report)
    return selected.reset_index(drop=True)


def _rank(passengers: tuple[int, int] | None, rail: bool) -> int:
    """1 (busiest) to 5. Stations without a published count rank below those with one."""
    if not rail:
        return 5
    if not isinstance(passengers, tuple):
        return 4
    per_day = passengers[0]
    return 1 if per_day >= 20_000 else 2 if per_day >= 4_000 else 3 if per_day >= 800 else 4


def _check_commune_link(
    selected: gpd.GeoDataFrame, municipalities: gpd.GeoDataFrame, report: Report
) -> None:
    """The commune number must agree with the location; both come from different publishers."""
    linked = selected[selected["in_municipality"]]
    polygons = municipalities.set_index("bfs").geometry
    distance = shapely.distance(
        linked.geometry.values, linked["bfs"].map(polygons).to_numpy(dtype=object)
    )
    share = float((distance <= 100).mean())
    report.check(
        "stops lie in the commune they name",
        share >= 0.99,
        f"{share:.2%} within 100 m, farthest {distance.max():.0f} m",
    )


def rail(
    segments: gpd.GeoDataFrame,
    points: gpd.GeoDataFrame,
    operators: Mapping[str, str],
    report: Report,
) -> gpd.GeoDataFrame:
    """Adds operator names, length and a derived network type."""
    frame = segments.copy()
    frame["operator"] = frame["operator_number"].map(operators)
    frame["length_km"] = (frame.geometry.length / 1000).round(2)
    frame["network"] = frame["operator_code"].map(_network_types(frame, points))
    report.count(
        "rail",
        source=len(segments),
        output=len(frame),
        length_km=round(float(frame.geometry.length.sum()) / 1000, 1),
        without_operator_name=int(frame["operator"].isna().sum()),
        segments_by_network=frame["network"].value_counts().to_dict(),
    )
    report.check(
        "rail segment ids are unique",
        not frame["source_id"].duplicated().any(),
        f"{int(frame['source_id'].duplicated().sum())} duplicates",
    )
    named = frame["from_name"].notna() & frame["to_name"].notna()
    report.check(
        "rail segments reference existing nodes",
        bool(named.all()),
        f"{int((~named).sum())} dangling references",
    )
    # Naming a line after a station on the other side of the country is worse than no name.
    wrong = 0
    for end in ("from", "to"):
        far = ~(frame[f"{end}_offset_m"] <= NODE_MISMATCH_M)
        frame.loc[far, f"{end}_name"] = None
        wrong += int(far.sum())
    report.count(
        "rail",
        names_removed_for_wrong_node_reference=wrong,
        line_ends_over_100_m_from_node=int(
            (frame["from_offset_m"] > 100).sum() + (frame["to_offset_m"] > 100).sum()
        ),
    )
    return frame


def _network_types(frame: gpd.GeoDataFrame, points: gpd.GeoDataFrame) -> dict[str, str]:
    """Classify each operator's network by the mode most of its nodes serve.

    The source has no tram flag. An operator without any passenger node counts as rail.
    """
    modes = dict(zip(points["number"], points["modes"], strict=True))
    result = {}
    for code, group in frame.groupby("operator_code"):
        served = [
            mode
            for number in pd.concat([group["from_number"], group["to_number"]])
            for mode in modes.get(number, [])
        ]
        score = {
            "rail": sum(mode in ("train", "rack railway") for mode in served),
            "tram": served.count("tram"),
            "metro": served.count("metro"),
        }
        result[code] = max(score, key=lambda key: score[key])
    return result


def check_alignment(stations: gpd.GeoDataFrame, rails: gpd.GeoDataFrame, report: Report) -> None:
    """Stations and rails come from separate datasets; confirm they describe the same places."""
    tree = shapely.STRtree(rails.geometry.values)
    _, distance = tree.query_nearest(
        stations.geometry.values, return_distance=True, all_matches=False
    )
    share = float((distance <= ALIGNMENT_TOLERANCE_M).mean())
    report.check(
        "railway stations lie on the rail network",
        share >= ALIGNMENT_SHARE,
        f"{share:.2%} within {ALIGNMENT_TOLERANCE_M:.0f} m, median {np.median(distance):.1f} m, "
        f"farthest {distance.max():.0f} m",
    )


def roads(
    source: gpd.GeoDataFrame, numbers: pd.DataFrame, country: Any, report: Report
) -> gpd.GeoDataFrame:
    """Merge road pieces that look and read the same, clipped to Switzerland.

    Numbered routes stay identifiable through `refs`, for example `";A1;A3;"` where two motorways
    share a carriageway. Pieces not yet open are left out.
    """
    opened = source[source["open"]]
    clipped = clip(opened, country)
    refs = numbers.groupby("uuid")["ref"].agg(
        lambda values: f";{';'.join(sorted(values, key=_ref))};"
    )
    clipped = clipped.assign(refs=clipped["uuid"].map(refs).fillna(""))
    keys = ["road_class", "ramp", "tunnel", "refs"]
    merged = [
        (*key, shapely.line_merge(shapely.union_all(group.geometry.values)))
        for key, group in clipped.groupby(keys)
    ]
    result = gpd.GeoDataFrame(merged, columns=[*keys, "geometry"], crs=source.crs)
    report.count(
        "road",
        source=len(source),
        dropped_not_open=len(source) - len(opened),
        dropped_outside_switzerland=len(opened) - len(clipped),
        merged_features=len(result),
        length_km=round(float(result.geometry.length.sum()) / 1000, 1),
    )
    return result


def _ref(value: str) -> tuple[str, int, str]:
    """Sort A1, A2, A10, then H1 and so on."""
    digits = "".join(character for character in value if character.isdigit())
    return value[0], int(digits or 0), value


def routes(road_layer: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    """One entity per numbered route, ramps excluded from its length."""
    lines = road_layer[~road_layer["ramp"] & (road_layer["refs"] != "")]
    exploded = lines.assign(ref=lines["refs"].str.strip(";").str.split(";")).explode("ref")
    rows = [
        {
            "ref": ref,
            "road_class": group.loc[group.geometry.length.idxmax(), "road_class"],
            "geometry": shapely.union_all(group.geometry.values),
        }
        for ref, group in exploded.reset_index(drop=True).groupby("ref")
    ]
    return gpd.GeoDataFrame(rows, columns=["ref", "road_class", "geometry"], crs=road_layer.crs)
