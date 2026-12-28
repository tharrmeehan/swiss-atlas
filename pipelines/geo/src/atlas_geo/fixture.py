"""Cuts small, real source extracts for offline tests and development.

The extracts keep the source schemas, so the fixture build runs the same code as the full one.
"""

import datetime as dt
import shutil
import zipfile
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import polars as pl
import pyogrio
import shapely

from atlas_geo import paths, sources
from atlas_geo.adapters import tlm3d
from atlas_geo.build import BOUNDARIES, FIXTURE, RAIL, REGIO, STOPS
from atlas_geo.geometry import LV95, WGS84, read
from atlas_geo.transit import gtfs
from atlas_geo.transit.build import LANDSCAPE, TIMETABLE

_REGIO_LAYERS = [
    "tlmregio_landcover_landcover",
    "tlmregio_hydrography_flowingwater",
    "tlmregio_names_namedlocation",
    "tlmregio_transportation_road",
]

# Trains of Appenzeller Bahnen, buses in Herisau, buses on request, and a cable car that publishes
# only an interval. Together they cover the cases the timetable build has to tell apart.
_SERVICES = [("22", None), ("799", None), ("801", "193"), ("215", None)]
# Roads and tracks are kept this close to the straight lines between neighbouring stops.
_CORRIDOR_M = 500.0


def make() -> None:
    manifest = sources.load_manifest()
    paths.FIXTURES.mkdir(parents=True, exist_ok=True)
    cantons = FIXTURE.cantons or frozenset()

    source = sources.open_member(manifest[BOUNDARIES])
    territories = read(source, "tlm_hoheitsgebiet")
    territories = territories[territories["kantonsnummer"].isin(cantons)]
    figures = read(source, "tlm_kantonsgebiet")
    figures = figures[figures["kantonsnummer"].isin(cantons)]
    area = shapely.union_all(territories.geometry.values)
    shapely.prepare(area)
    _write(BOUNDARIES, {"tlm_hoheitsgebiet": territories, "tlm_kantonsgebiet": figures})

    source = sources.open_member(manifest[STOPS])
    points = read(source, "Betriebspunkt")
    companies = read(source, "TransportunternehmenOeV", read_geometry=False)

    rail_source = sources.open_member(manifest[RAIL])
    segments = _touching(read(rail_source, "Netzsegment"), area)
    nodes = read(rail_source, "Netzknoten")
    used = set(segments["rAnfangsknoten"]) | set(segments["rEndknoten"])
    nodes = nodes[nodes["interlis_oid"].isin(used)]
    _write(RAIL, {"Netzsegment": segments, "Netzknoten": nodes})

    # Keep the stops at rail nodes outside the area: network types depend on them.
    near = shapely.intersects(area, points.geometry.values)
    at_node = points["Nummer"].isin(nodes["Betriebspunkt_Nummer"])
    _write(STOPS, {"Betriebspunkt": points[near | at_node], "TransportunternehmenOeV": companies})

    source = sources.open_member(manifest[REGIO])
    layers = {name: _touching(read(source, name, bbox=area.bounds), area) for name in _REGIO_LAYERS}
    links = read(source, "tlmregio_transportation_rel_road_roadnumber", read_geometry=False)
    roads = layers["tlmregio_transportation_road"]["uuid"]
    links = links[links["tlmregio_road_uuid"].isin(roads)]
    numbers = read(source, "tlmregio_transportation_roadnumber", read_geometry=False)
    numbers = numbers[numbers["uuid"].isin(links["tlmregio_roadnumber_uuid"])]
    _write(
        REGIO,
        layers
        | {
            "tlmregio_transportation_rel_road_roadnumber": links,
            "tlmregio_transportation_roadnumber": numbers,
        },
    )

    corridor = _timetable(sources.open_member(manifest[TIMETABLE]))
    source = sources.open_member(manifest[LANDSCAPE])
    layers = {}
    for name in (tlm3d.ROADS, tlm3d.RAILWAYS, tlm3d.CABLEWAYS):
        frame = _touching(read(source, name, bbox=corridor.bounds), corridor)
        layers[name] = frame[[column for column in tlm3d.COLUMNS if column in frame] + ["geometry"]]
    kinds = layers[tlm3d.ROADS]["OBJEKTART"].isin(tlm3d.ROAD_SPEED)
    layers[tlm3d.ROADS] = layers[tlm3d.ROADS][kinds]
    _write(LANDSCAPE, layers)


def _timetable(archive: Path) -> Any:
    """Cut the feed to a few operators. Returns the area their vehicles may pass."""
    folder = gtfs.unpack(archive, paths.WORK)
    routes = gtfs.table(folder, "routes.txt")
    chosen = pl.any_horizontal(
        (pl.col("agency_id") == agency)
        & (pl.lit(line is None) | (pl.col("route_short_name") == (line or "")))
        for agency, line in _SERVICES
    )
    routes = routes.filter(chosen)
    trips = gtfs.table(folder, "trips.txt").join(routes, on="route_id", how="semi")
    times = (
        pl.scan_csv(folder / "stop_times.txt", infer_schema=False)
        .join(trips.lazy().select("trip_id"), on="trip_id", how="semi", maintain_order="left")
        .collect()
    )
    stops = gtfs.table(folder, "stops.txt").join(times, on="stop_id", how="semi")
    tables = {
        "agency.txt": gtfs.table(folder, "agency.txt").join(routes, on="agency_id", how="semi"),
        "routes.txt": routes,
        "trips.txt": trips,
        "stop_times.txt": times,
        "stops.txt": stops,
        "feed_info.txt": gtfs.table(folder, "feed_info.txt"),
        "frequencies.txt": gtfs.table(folder, "frequencies.txt").join(
            trips, on="trip_id", how="semi"
        ),
        **{
            name: gtfs.table(folder, name).join(trips, on="service_id", how="semi")
            for name in ("calendar.txt", "calendar_dates.txt")
        },
    }
    target = paths.FIXTURES / f"{TIMETABLE}.zip"
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as bundle:
        for name, frame in tables.items():
            # A fixed time stamp, so that cutting the same extract twice gives the same file.
            entry = zipfile.ZipInfo(name, dt.datetime(2026, 1, 1).timetuple()[:6])
            entry.compress_type = zipfile.ZIP_DEFLATED
            bundle.writestr(entry, frame.write_csv())
    print(f"{target.name:<36} {target.stat().st_size / 1e6:6.2f} MB")
    shutil.rmtree(folder)

    points = np.asarray(
        gpd.GeoSeries(
            gpd.points_from_xy(stops["stop_lon"].cast(float), stops["stop_lat"].cast(float)),
            crs=WGS84,
        )
        .to_crs(LV95)
        .values
    )
    row = dict(zip(stops["stop_id"], range(stops.height), strict=True))
    ordered = times.with_columns(pl.col("stop_sequence").cast(pl.Int32)).sort(
        "trip_id", "stop_sequence"
    )
    pairs = (
        ordered.select("stop_id", after=pl.col("stop_id").shift(-1).over("trip_id"))
        .drop_nulls()
        .unique()
    )
    ends = np.column_stack(
        [
            points[[row[stop] for stop in pairs["stop_id"]]],
            points[[row[stop] for stop in pairs["after"]]],
        ]
    )
    lines = [shapely.LineString(pair) for pair in ends]
    return shapely.union_all(shapely.buffer(lines, _CORRIDOR_M))


def _touching(frame: gpd.GeoDataFrame, area: shapely.Geometry) -> gpd.GeoDataFrame:
    return frame[shapely.intersects(area, frame.geometry.values)]


def _write(source_id: str, layers: dict[str, gpd.GeoDataFrame]) -> None:
    target = paths.FIXTURES / f"{source_id}.gpkg"
    target.unlink(missing_ok=True)
    for name, frame in layers.items():
        pyogrio.write_dataframe(frame, target, layer=name, append=target.exists())
    print(f"{target.name:<36} {target.stat().st_size / 1e6:6.2f} MB")
