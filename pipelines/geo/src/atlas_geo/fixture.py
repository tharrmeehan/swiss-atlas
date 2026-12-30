"""Cuts small, real source extracts for offline tests and development.

The extracts keep the source schemas, so the fixture build runs the same code as the full one.
"""

import datetime as dt
import shutil
import zipfile
from collections.abc import Mapping
from dataclasses import replace
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import pandas as pd
import polars as pl
import pyogrio
import shapely

from atlas_geo import paths, sources
from atlas_geo.adapters import osm, statistics, tlm3d
from atlas_geo.build import BOUNDARIES, FIXTURE, RAIL, REGIO, STOPS
from atlas_geo.contracts import Source
from atlas_geo.geometry import LV95, WGS84, read
from atlas_geo.population.config import CHANGES, MATRIX, MATRIX_YEAR
from atlas_geo.roads.build import ROADS, region_bbox
from atlas_geo.transit import gtfs
from atlas_geo.transit.build import LANDSCAPE, TIMETABLE
from atlas_geo.transit.colors import HRDF, ZVV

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
# Less than the national build uses. Ways that cross the border further out are not in the extract.
_WALK_BUFFER_M = 200.0
_ROAD_TAGS = frozenset(
    {
        "highway", "name", "ref", "oneway", "junction", "access", "vehicle", "motor_vehicle",
        "motorcar", "maxspeed", "source", "tunnel", "bridge", "lanes",
    }
)  # fmt: skip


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

    _commuters(
        sources.open_member(manifest[MATRIX]),
        set(territories["bfs_nummer"]),
        statistics.commune_changes(sources.fetch(manifest[CHANGES])),
    )

    corridor = _timetable(sources.open_member(manifest[TIMETABLE]))
    _colors(manifest)
    source = sources.open_member(manifest[LANDSCAPE])
    layers = {}
    for name in (tlm3d.ROADS, tlm3d.RAILWAYS, tlm3d.CABLEWAYS):
        heights = name == tlm3d.ROADS
        frame = _touching(read(source, name, bbox=corridor.bounds, heights=heights), corridor)
        layers[name] = frame[[column for column in tlm3d.COLUMNS if column in frame] + ["geometry"]]
    kinds = layers[tlm3d.ROADS]["OBJEKTART"].isin(tlm3d.ROAD_SPEED)
    layers[tlm3d.ROADS] = layers[tlm3d.ROADS][kinds]
    commune = territories[territories["bfs_nummer"].isin(FIXTURE.driving.communes)]
    _roads(sources.open_member(manifest[ROADS]), shapely.union_all(commune.geometry.values))
    commune = territories[territories["bfs_nummer"].isin(FIXTURE.walking)]
    _streets(source, shapely.union_all(commune.geometry.values), layers)
    _write(LANDSCAPE, layers)


def _streets(source: Path, commune: Any, layers: dict[str, gpd.GeoDataFrame]) -> None:
    """Everything the walking network of the commune needs, added to the extract for the buses."""
    around = shapely.buffer(commune, _WALK_BUFFER_M)
    full = _touching(read(source, tlm3d.ROADS, bbox=around.bounds, heights=True), around)
    full = full[[column for column in tlm3d.COLUMNS if column in full] + ["geometry"]]
    others = layers[tlm3d.ROADS]
    others = others[~others["UUID"].isin(full["UUID"])]
    streets = gpd.GeoDataFrame(pd.concat([full, others], ignore_index=True))
    # The writer cannot store a column of empty dates that has a time zone.
    opening = pd.to_datetime(streets["EROEFFNUNGSDATUM"], utc=True)
    streets["EROEFFNUNGSDATUM"] = opening.dt.tz_localize(None)
    layers[tlm3d.ROADS] = streets

    for name, columns in (
        (tlm3d.BUILDINGS, ["UUID", "OBJEKTART", "NUTZUNG"]),
        (tlm3d.AREAS, ["UUID", "OBJEKTART"]),
    ):
        layers[name] = _touching(read(source, name, bbox=commune.bounds, columns=columns), commune)
    links = read(source, tlm3d.SCHOOL_LINKS, read_geometry=False)
    links = links[links["TLM_NUTZUNGSAREAL_UUID"].isin(layers[tlm3d.AREAS]["UUID"])]
    schools = read(source, tlm3d.SCHOOLS, read_geometry=False, columns=["UUID", "ISCED_STUFE"])
    numbered = read(source, tlm3d.ROUTE_LINKS, read_geometry=False)
    numbered = numbered[numbered["TLM_STRASSE_UUID"].isin(streets["UUID"])]
    routes = read(
        source, tlm3d.ROUTES, read_geometry=False, columns=["UUID", "OBJEKTART", "ROUTENNUMMER"]
    )
    layers.update(
        {
            tlm3d.SCHOOL_LINKS: links,
            tlm3d.SCHOOLS: schools[schools["UUID"].isin(links["TLM_SCHULE_UUID"])],
            tlm3d.ROUTE_LINKS: numbered,
            tlm3d.ROUTES: routes[routes["UUID"].isin(numbered["TLM_STRASSENROUTE_UUID"])],
        }
    )


def _roads(source: Path, area: Any) -> None:
    """Every road a car could be asked about, in the box the build reads, without unused tags."""
    degrees = region_bbox(area, FIXTURE.driving.buffer_m)
    data = osm.read(source, degrees)
    # Tracks and service roads are only counted. Without them the extract is a quarter as large.
    ways = [
        replace(way, tags={k: v for k, v in way.tags.items() if k.split(":")[0] in _ROAD_TAGS})
        for way in data.ways
        if way.tags["highway"] not in ("service", "track")
    ]
    used = {node for way in ways for node in way.nodes}
    target = paths.FIXTURES / f"{ROADS}.osm.pbf"
    osm.write(
        replace(data, ways=ways, position={n: p for n, p in data.position.items() if n in used}),
        target,
    )
    print(f"{target.name:<36} {target.stat().st_size / 1e6:6.2f} MB")


def _commuters(source: Path, communes: set[int], changes: dict[int, int]) -> None:
    """Rows of the residents of the extract, also under the former numbers of their communes."""
    communes = communes | {old for old, new in changes.items() if new in communes}
    table = pl.read_csv(source, infer_schema=False).filter(
        pl.col("REF_YEAR") == MATRIX_YEAR,
        pl.col("PERSPECTIVE") == "R",
        pl.col("GEO_COMM_RESID").cast(pl.Int64).is_in(communes),
    )
    target = paths.FIXTURES / f"{MATRIX}.csv"
    table.write_csv(target)
    print(f"{target.name:<36} {target.stat().st_size / 1e6:6.2f} MB")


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
    _bundle(TIMETABLE, {name: frame.write_csv() for name, frame in tables.items()})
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


def _colors(manifest: Mapping[str, Source]) -> None:
    """Lines and their colours in full, but only the journeys of the timetable extract."""
    with zipfile.ZipFile(paths.FIXTURES / f"{TIMETABLE}.zip") as bundle:
        trips = pl.read_csv(bundle.read("trips.txt"), infer_schema=False)
    journeys = set(trips["original_trip_id"].drop_nulls())

    with zipfile.ZipFile(sources.open_member(manifest[HRDF])) as bundle:
        texts = [
            row
            for row in bundle.read("INFOTEXT_DE").decode("utf-8").splitlines()
            if row[10:].strip() in journeys
        ]
        numbers = {row[:9] for row in texts}
        kept: list[str] = []
        journey: list[str] = []
        with bundle.open("FPLAN") as file:
            for raw in file:
                if raw.startswith(b"*Z"):
                    kept += _known(journey, numbers)
                    journey = []
                if raw.startswith((b"*Z", b"*I JY", b"*L")):
                    journey.append(raw.decode("utf-8").rstrip())
        kept += _known(journey, numbers)
        _bundle(
            HRDF,
            {
                "ECKDATEN": bundle.read("ECKDATEN").decode("utf-8"),
                "LINIE": bundle.read("LINIE").decode("utf-8"),
                "INFOTEXT_DE": "\n".join([*texts, ""]),
                "FPLAN": "\n".join([*kept, ""]),
            },
        )

    with zipfile.ZipFile(sources.open_member(manifest[ZVV])) as bundle:
        tables = {
            name: pl.read_csv(bundle.read(name), infer_schema=False, empty_string_is_null=False)
            for name in ("routes.txt", "trips.txt", "calendar.txt")
        }
    known = pl.col("original_trip_id").is_in(sorted(journeys - {""}))
    tables["trips.txt"] = tables["trips.txt"].filter(known)
    _bundle(ZVV, {name: frame.write_csv() for name, frame in tables.items()})


def _known(journey: list[str], numbers: set[str]) -> list[str]:
    return (
        journey if any(row.startswith("*I JY") and row[29:38] in numbers for row in journey) else []
    )


def _bundle(source_id: str, files: Mapping[str, str]) -> None:
    target = paths.FIXTURES / f"{source_id}.zip"
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as bundle:
        for name, text in files.items():
            # A fixed time stamp, so that cutting the same extract twice gives the same file.
            entry = zipfile.ZipInfo(name, dt.datetime(2026, 1, 1).timetuple()[:6])
            entry.compress_type = zipfile.ZIP_DEFLATED
            bundle.writestr(entry, text)
    print(f"{target.name:<36} {target.stat().st_size / 1e6:6.2f} MB")


def _touching(frame: gpd.GeoDataFrame, area: shapely.Geometry) -> gpd.GeoDataFrame:
    return frame[shapely.intersects(area, frame.geometry.values)]


def _write(source_id: str, layers: dict[str, gpd.GeoDataFrame]) -> None:
    target = paths.FIXTURES / f"{source_id}.gpkg"
    target.unlink(missing_ok=True)
    for name, frame in layers.items():
        pyogrio.write_dataframe(frame, target, layer=name, append=target.exists())
    print(f"{target.name:<36} {target.stat().st_size / 1e6:6.2f} MB")
