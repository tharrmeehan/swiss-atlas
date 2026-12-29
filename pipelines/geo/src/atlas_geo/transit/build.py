"""Runs the timetable part of the build and describes the result in `transit.json`."""

import shutil
from collections.abc import Mapping
from pathlib import Path
from typing import Any, get_args

import geopandas as gpd
import numpy as np
import polars as pl
import shapely

from atlas_geo.adapters import tlm3d, tlmregio, transport
from atlas_geo.contracts import (
    ColorRegistry,
    DailyTrips,
    Source,
    TransitManifest,
    TransitMode,
    TransitModeInfo,
)
from atlas_geo.geometry import LV95, WGS84
from atlas_geo.report import Report
from atlas_geo.transit import colors, export, gtfs, matching, networks
from atlas_geo.transit.network import Network

TIMETABLE = "ski.timetable-2027"
RAIL = "bav.schienennetz"
STOPS = "bav.haltestellen-oev"
LANDSCAPE = "swisstopo.swisstlm3d"
REGIO = "swisstopo.swisstlmregio"

# Stops of the timetable and of the federal stops file share a number; both should mean one place.
SAME_PLACE_M = 500.0

METHODS: dict[TransitMode, tuple[list[str], str]] = {
    "rail": (
        [RAIL, LANDSCAPE],
        "Shortest way along the federal railway network between two scheduled stops, on one gauge. "
        "Where that network has a gap, single tracks of swissTLM3D are used. The real train may "
        "take a parallel line.",
    ),
    "tram": (
        [RAIL, LANDSCAPE],
        "Shortest way along tram and metro lines between two scheduled stops. Where the federal "
        "network has a gap, single tracks of swissTLM3D are used.",
    ),
    "bus": (
        [LANDSCAPE],
        "Quickest way along swissTLM3D roads of at least 3 m width between two scheduled stops, "
        "preferring main roads. One-way streets and turn bans are not known.",
    ),
    "ferry": (
        [REGIO],
        "Shortest way along the boat lines of the 1:200,000 landscape model.",
    ),
    "cableway": (
        [LANDSCAPE],
        "Along the cableway, lift or funicular line in swissTLM3D.",
    ),
}


def build(
    timetable: Path,
    inputs: Mapping[str, Path],
    sources: Mapping[str, Source],
    cantons: gpd.GeoDataFrame,
    work: Path,
    target: Path,
    report: Report,
) -> tuple[TransitManifest, ColorRegistry]:
    """Write one timetable file per mode into `target`."""
    folder = gtfs.unpack(timetable, work)
    feed = gtfs.load(folder, report)
    journeys = colors.journeys(folder)
    # 2 GB of text that nothing needs any more.
    shutil.rmtree(folder)
    places = np.asarray(
        gpd.GeoSeries(gpd.points_from_xy(feed.stops["lon"], feed.stops["lat"]), crs=WGS84)
        .to_crs(LV95)
        .values
    )
    _check_stops(feed, places, transport.operating_points(inputs[STOPS]), report)
    registry = colors.build(journeys, feed, TIMETABLE, places, cantons, inputs, sources, report)

    modes = []
    for mode in get_args(TransitMode):
        if feed.patterns.filter(pl.col("mode") == mode).is_empty():
            continue
        found = matching.match(mode, feed, places, _networks(mode, inputs, feed, report), report)
        path = target / f"transit-{mode}.bin"
        size = export.write_mode(mode, feed, found, path)
        report.count(f"transit_{mode}", **size)
        modes.append(_describe(mode, feed, found, path, size, report))
    manifest = TransitManifest(
        schema_version="1.0",
        dataset_id=TIMETABLE,
        feed_version=feed.version,
        timezone=feed.timezone,
        first_date=feed.first.isoformat(),
        last_date=feed.last.isoformat(),
        latest_minute=int(report.counts["transit"]["latest_service_minute"]),
        modes=modes,
    )
    return manifest, registry


def _networks(
    mode: TransitMode, inputs: Mapping[str, Path], feed: gtfs.Feed, report: Report
) -> list[Network]:
    match mode:
        case "rail" | "tram":
            source = inputs[RAIL]
            official = networks.rail(
                transport.rail_segments(source), transport.rail_nodes(source), report
            )
            return official + networks.tracks(tlm3d.tracks(inputs[LANDSCAPE]))
        case "bus":
            return [networks.road(tlm3d.roads(inputs[LANDSCAPE], feed.first))]
        case "ferry":
            return [networks.ferry(tlmregio.ship_routes(inputs[REGIO]))]
        case "cableway":
            return [networks.cableway(tlm3d.cableways(inputs[LANDSCAPE]))]


def _check_stops(feed: gtfs.Feed, places: Any, points: gpd.GeoDataFrame, report: Report) -> None:
    """Confirm the join by number with the location, which the two files state independently."""
    used = np.unique(
        feed.patterns.select("stops").explode("stops", empty_as_null=False).to_series().to_numpy()
    )
    numbers = feed.stops["number"].to_numpy()[used]
    swiss = numbers // 100_000 == 85
    known = dict(zip(points["number"], points.geometry, strict=True))
    row = [known.get(int(number)) for number in numbers[swiss]]
    matched = np.array([point is not None for point in row], dtype=np.bool_)
    distance = shapely.distance(places[used][swiss][matched], np.array(row, dtype=object)[matched])
    share = float((distance <= SAME_PLACE_M).mean()) if len(distance) else 0.0
    report.count(
        "transit_stops",
        used=len(used),
        with_swiss_number=int(swiss.sum()),
        in_federal_stops_file=int(matched.sum()),
        distinct_numbers_not_in_federal_file=len(set(numbers[swiss][~matched].tolist())),
        median_distance_m=round(float(np.median(distance)), 1) if len(distance) else None,
        farther_than_500_m=int((distance > SAME_PLACE_M).sum()),
    )
    report.check(
        "timetable stops lie where the federal stops file puts them",
        share >= 0.995,
        f"{share:.2%} within {SAME_PLACE_M:.0f} m",
    )


def _describe(
    mode: TransitMode,
    feed: gtfs.Feed,
    paths: matching.ModePaths,
    file: Path,
    size: Mapping[str, int],
    report: Report,
) -> TransitModeInfo:
    is_leg = np.ones(len(paths.stops), dtype=np.bool_)
    is_leg[paths.first[1:] - 1] = False
    with_path = np.add.reduceat((paths.legs >= 0).astype(np.int64), paths.first[:-1])
    legs = np.add.reduceat(is_leg.astype(np.int64), paths.first[:-1])
    state = np.where(with_path == legs, 0, np.where(with_path > 0, 1, 2))

    trips = feed.trips.filter(pl.col("mode") == mode)
    on_request = feed.routes["on_request"].to_numpy()[trips["route_idx"].to_numpy()]
    group = np.where(
        on_request, 3, state[np.searchsorted(paths.patterns, trips["pattern_idx"].to_numpy())]
    )
    mask = trips["mask_idx"].to_numpy()
    daily = [
        (np.bincount(mask[group == kind], minlength=len(feed.masks)) @ feed.masks).tolist()
        for kind in range(4)
    ]
    counts = report.counts[f"transit_paths_{mode}"]
    datasets, method = METHODS[mode]
    return TransitModeInfo(
        mode=mode,
        path=file.name,
        trips=size["trips"],
        patterns=size["patterns"],
        legs=size["legs"],
        stop_pairs=counts["stop_pairs_in_switzerland"],
        stop_pairs_with_path=counts["stop_pairs_in_switzerland_with_path"],
        headway_trips_excluded=report.counts["transit"]
        .get("trips_dropped_headway_only", {})
        .get(mode, 0),
        path_dataset_ids=datasets,
        path_method=method,
        daily=DailyTrips(
            complete=daily[0], partial=daily[1], unmapped=daily[2], on_request=daily[3]
        ),
    )
