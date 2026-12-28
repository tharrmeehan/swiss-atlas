"""Cuts small, real source extracts for offline tests and development.

The extracts keep the source schemas, so the fixture build runs the same code as the full one.
"""

import geopandas as gpd
import pyogrio
import shapely

from atlas_geo import paths, sources
from atlas_geo.build import BOUNDARIES, FIXTURE, RAIL, REGIO, STOPS
from atlas_geo.geometry import read

_REGIO_LAYERS = [
    "tlmregio_landcover_landcover",
    "tlmregio_hydrography_flowingwater",
    "tlmregio_names_namedlocation",
    "tlmregio_transportation_road",
]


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


def _touching(frame: gpd.GeoDataFrame, area: shapely.Geometry) -> gpd.GeoDataFrame:
    return frame[shapely.intersects(area, frame.geometry.values)]


def _write(source_id: str, layers: dict[str, gpd.GeoDataFrame]) -> None:
    target = paths.FIXTURES / f"{source_id}.gpkg"
    target.unlink(missing_ok=True)
    for name, frame in layers.items():
        pyogrio.write_dataframe(frame, target, layer=name, append=target.exists())
    print(f"{target.name:<36} {target.stat().st_size / 1e6:6.2f} MB")
