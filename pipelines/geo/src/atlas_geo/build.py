"""Runs the full build: sources → normalized layers → checks → web artifacts."""

import datetime as dt
import json
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import geopandas as gpd
import pandas as pd
import shapely
from pyproj import Transformer

from atlas_geo import emissions, geography, landscape, mobility, paths, sources, streets, tiles
from atlas_geo.adapters import boundaries, directory, tlm3d, tlmregio, transport
from atlas_geo.contracts import (
    Artifact,
    BBox,
    Catalog,
    ColorRegistry,
    DatasetManifest,
    EmissionRegister,
    Entity,
    EntityIndex,
    LayerInfo,
    PassengerCount,
    PopulationManifest,
    Position,
    RoadManifest,
    Source,
    TransitManifest,
    WalkManifest,
)
from atlas_geo.geometry import (
    BOUNDARY_TOLERANCE_M,
    FALLBACK_TOLERANCE_M,
    LV95,
    WGS84,
    simplify_coverage,
    to_wgs84,
)
from atlas_geo.population import build as population
from atlas_geo.population import sensitivity
from atlas_geo.report import Report
from atlas_geo.roads import build as roads
from atlas_geo.roads import export as road_files
from atlas_geo.roads.config import HERISAU, SWITZERLAND, Region
from atlas_geo.tiles import MAX_ZOOM, MIN_ZOOM, TileLayer
from atlas_geo.transit import build as transit
from atlas_geo.walking import build as walking
from atlas_geo.walking.config import REGIONS

BOUNDARIES = "swisstopo.swissboundaries3d"
RAIL = "bav.schienennetz"
STOPS = "bav.haltestellen-oev"
REGIO = "swisstopo.swisstlmregio"
LANDSCAPE = "swisstopo.swisstlm3d"
COMMUNES = "bfs.communes"
PASSENGERS = "sbb.passenger-frequency"
LABELS = "wikidata.labels"
LAKE_LABELS = "wikidata.lakes"

# Documented by swisstopo in the release notes of the 2026 edition.
POPULATION_DATE = "2024-12-31"
COUNTRY_ID = "country:CH"
# Everybody and every car. Too large for the repository, and under the ODbL as a whole.
FULL_FOLDER = "full"
EMISSIONS = "emissions.json"
COUNTRY_ALIASES = ["Schweiz", "Suisse", "Svizzera", "Svizra", "CH"]

# The LV95 origin is the old observatory in Bern; its WGS84 position is published by swisstopo.
CONTROL_LV95 = (2_600_000.0, 1_200_000.0)
CONTROL_WGS84 = (7.438632, 46.951083)
CONTROL_TOLERANCE_DEG = 0.00002


@dataclass(frozen=True)
class Profile:
    """What to build. A fixture covers whole cantons, so every check still applies to it."""

    name: Literal["switzerland", "fixture"]
    output: Path
    work: Path
    report: Path
    # Communes that get a walking network, by official number.
    walking: tuple[int, ...]
    # Where residents may drive.
    driving: Region
    cantons: frozenset[int] | None = None


FULL = Profile(
    "switzerland",
    paths.WEB_DATA,
    paths.WORK / "full",
    paths.REPORTS / "build.json",
    REGIONS,
    SWITZERLAND,
)
# Appenzell Ausserrhoden and Innerrhoden: small, adjacent, with exclaves and narrow-gauge rail.
FIXTURE = Profile(
    "fixture",
    paths.FIXTURE_OUT,
    paths.WORK / "fixture",
    paths.WORK / "fixture-report.json",
    (3001,),  # Herisau
    HERISAU,
    frozenset({15, 16}),
)


def resolve_inputs(profile: Profile, manifest: dict[str, Source]) -> dict[str, Path]:
    if profile.cantons is None:
        return {source.id: sources.open_member(source) for source in manifest.values()}
    vendored = {s.id: sources.fetch(s) for s in manifest.values() if s.kind == "vendored"}
    return vendored | {
        source.id: paths.FIXTURES / f"{source.id}{fixture_suffix(source)}"
        for source in manifest.values()
        if source.kind == "download"
    }


def fixture_suffix(source: Source) -> str:
    for ending in (".csv", ".osm.pbf"):
        if source.path.endswith(ending):
            return ending
    return ".gpkg" if any(kind in source.path for kind in (".gpkg", ".gdb")) else ".zip"


def run(profile: Profile) -> Catalog:
    manifest = sources.load_manifest()
    inputs = resolve_inputs(profile, manifest)
    report = Report()
    _check_projection(report)

    # Geography
    communes = directory.communes(inputs[COMMUNES])
    canton_codes = directory.canton_codes(inputs[COMMUNES])
    if profile.cantons is not None:
        communes = communes[communes["canton"].isin(profile.cantons)]
        canton_codes = canton_codes[canton_codes["canton"].isin(profile.cantons)]
    geo = geography.build(
        boundaries.territories(inputs[BOUNDARIES]),
        boundaries.cantons(inputs[BOUNDARIES]),
        canton_codes,
        communes,
        report,
    )

    # Mobility
    points = transport.operating_points(inputs[STOPS])
    operators = transport.operators(inputs[STOPS])
    passengers = directory.passengers(inputs[PASSENGERS])
    stops = mobility.stops(points, geo.municipalities, geo.country, passengers, report)
    stops["operator"] = stops["operator_number"].map(operators)
    rail = mobility.rail(transport.rail_segments(inputs[RAIL]), points, operators, report)
    stations = stops[stops["is_rail"]].reset_index(drop=True)
    mobility.check_alignment(stations, rail, report)
    road_layer = mobility.roads(
        tlmregio.roads(inputs[REGIO]), tlmregio.road_numbers(inputs[REGIO]), geo.country, report
    )

    opened = dt.date.fromisoformat(manifest[LANDSCAPE].retrieved_at)
    routes = mobility.routes(road_layer)
    street_layer = streets.build(
        tlm3d.streets(inputs[LANDSCAPE], opened),
        tlm3d.road_refs(inputs[LANDSCAPE]),
        set(routes["ref"]),
        geo.country,
        report,
    )

    # Landscape
    lakes = landscape.lakes(tlmregio.lakes(inputs[REGIO]), geo.country, report)
    rivers = landscape.rivers(tlmregio.rivers(inputs[REGIO]), geo.country, report)
    cover = landscape.landcover(tlmregio.landcover(inputs[REGIO]), geo.country, report)
    places = landscape.places(tlmregio.places(inputs[REGIO]), geo.country, report)

    lake_names = landscape.lake_aliases(lakes, directory.lake_labels(inputs[LAKE_LABELS]), report)
    entities = _entities(
        geo,
        stations,
        lakes,
        routes,
        directory.aliases(inputs[LABELS]),
        lake_names,
        report,
    )
    _check_entities(entities, report)
    bounds = next(entity.bbox for entity in entities if entity.kind == "country")
    report.check(
        "bounds are plausible longitude/latitude",
        5.9 < bounds[0] < bounds[2] < 10.6 and 45.7 < bounds[1] < bounds[3] < 47.9,
        f"{bounds}",
    )
    # Build next to the target and swap at the end, so a failed run keeps the previous artifacts.
    staging = profile.work / "staging"
    shutil.rmtree(staging, ignore_errors=True)
    staging.mkdir(parents=True)
    try:
        # A missing commune invalidates the model's input margins. Keep the failed checks
        # even when synthesis has to stop before it can produce any records.
        report.raise_on_failure()
        settlement = cover[cover["cover"] == "settlement"]
        residents, model, everybody = population.build(
            inputs,
            manifest,
            geo.municipalities,
            dict(zip(geo.cantons["canton"], geo.cantons["code"], strict=True)),
            settlement,
            manifest[BOUNDARIES],
            POPULATION_DATE,
            staging,
            report,
            national=profile.cantons is None,
        )
        walks = walking.build(
            profile.walking,
            inputs,
            manifest[LANDSCAPE],
            opened,
            geo.municipalities,
            settlement,
            model,
            residents.build_id,
            staging,
            report,
        )
        roads.build(
            profile.driving,
            inputs,
            manifest,
            geo.municipalities,
            geo.country,
            everybody,
            residents.build_id,
            lambda frame, target: _car_roads(frame, profile.work / "tiles", target),
            profile.work,
            staging / FULL_FOLDER,
            report,
        )
        timetable, line_colors = transit.build(
            inputs[transit.TIMETABLE],
            inputs,
            manifest,
            geo.cantons,
            profile.work,
            staging,
            report,
        )
        report.raise_on_failure()
    finally:
        report.write(profile.report)
    _write_json(staging / "transit.json", timetable.model_dump(by_alias=True))
    # A colour that is not published is left out.
    _write_json(staging / "colors.json", line_colors.model_dump(by_alias=True, exclude_none=True))
    _write_json(staging / "population.json", residents.model_dump(by_alias=True))
    _write_json(staging / "walks.json", walks.model_dump(by_alias=True))
    _write_emissions(staging, manifest, inputs)

    tilesets = {
        "geography": _geography_layers(geo),
        "landscape": _landscape_layers(lakes, rivers, cover, places),
        "mobility": _mobility_layers(rail, stops, road_layer),
    }
    layer_info = [
        info
        for name, layers in tilesets.items()
        for info in _build_tileset(name, layers, profile.work / "tiles", staging)
    ]
    layer_info += _build_tileset(
        "streets",
        [_street_layer(street_layer)],
        profile.work / "tiles",
        staging,
        min_zoom=streets.MIN_ZOOM,
        max_zoom=streets.MAX_ZOOM,
    )
    _write_json(
        staging / "index.json",
        EntityIndex(schema_version="1.0", entities=entities).model_dump(
            by_alias=True, exclude_defaults=True
        ),
    )
    _write_json(staging / "fallback.geojson", _fallback(geo, lakes))
    catalog = Catalog(
        schema_version="1.0",
        profile=profile.name,
        bounds=bounds,
        population_date=POPULATION_DATE,
        datasets=[_dataset(source) for source in manifest.values()],
        layers=layer_info,
        artifacts=[_artifact(path) for path in sorted(staging.iterdir()) if path.is_file()],
    )
    _write_json(staging / "catalog.json", catalog.model_dump(by_alias=True), indent=2)

    shutil.rmtree(profile.output, ignore_errors=True)
    profile.output.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(staging, profile.output)
    return catalog


def run_emissions(profile: Profile) -> Catalog:
    """Rebuild only the register of emission factors. All other files stay as they are published.

    With the same sources the result equals the one of `run`.
    """
    manifest = sources.load_manifest()
    published = _check_artifacts(profile.output)
    pinned = {source.id: source.sha256 for source in manifest.values()}
    used = {dataset.id: dataset.sha256 for dataset in published.datasets}
    changed = {id for id, _ in pinned.items() ^ used.items()} - {emissions.ENERGY}
    if changed:
        raise sources.SourceError(f"other sources changed too, run a full build: {sorted(changed)}")
    inputs = {emissions.ENERGY: sources.fetch(manifest[emissions.ENERGY])}
    _write_emissions(profile.output, manifest, inputs)
    files = {artifact.path for artifact in published.artifacts} | {EMISSIONS}
    catalog = published.model_copy(
        update={
            "datasets": [_dataset(source) for source in manifest.values()],
            "artifacts": [_artifact(profile.output / name) for name in sorted(files)],
        }
    )
    _write_json(profile.output / "catalog.json", catalog.model_dump(by_alias=True), indent=2)
    return catalog


def population_sensitivity() -> None:
    inputs = resolve_inputs(FULL, sources.load_manifest())
    report = Report()
    geo = geography.build(
        boundaries.territories(inputs[BOUNDARIES]),
        boundaries.cantons(inputs[BOUNDARIES]),
        directory.canton_codes(inputs[COMMUNES]),
        directory.communes(inputs[COMMUNES]),
        report,
    )
    cover = landscape.landcover(tlmregio.landcover(inputs[REGIO]), geo.country, report)
    sensitivity.run(
        inputs,
        geo.municipalities,
        dict(zip(geo.cantons["canton"], geo.cantons["code"], strict=True)),
        cover[cover["cover"] == "settlement"],
        paths.REPORTS / "population-sensitivity.json",
    )


def _check_artifacts(output: Path) -> Catalog:
    catalog = Catalog.model_validate_json((output / "catalog.json").read_text(encoding="utf-8"))
    listed = {artifact.path for artifact in catalog.artifacts} | {"catalog.json"}
    present = {
        path.name for path in output.iterdir() if path.is_file() and not path.name.startswith(".")
    }
    if listed != present:
        raise sources.SourceError(f"artifacts differ from the catalog: {sorted(listed ^ present)}")
    for artifact in catalog.artifacts:
        path = output / artifact.path
        if sources.sha256(path) != artifact.sha256:
            raise sources.SourceError(f"{artifact.path} does not match its catalog checksum")
    return catalog


def verify(output: Path) -> Catalog:
    """Re-read published artifacts and compare them with their catalog."""
    catalog = _check_artifacts(output)
    EntityIndex.model_validate_json((output / "index.json").read_text(encoding="utf-8"))
    TransitManifest.model_validate_json((output / "transit.json").read_text(encoding="utf-8"))
    ColorRegistry.model_validate_json((output / "colors.json").read_text(encoding="utf-8"))
    PopulationManifest.model_validate_json((output / "population.json").read_text(encoding="utf-8"))
    WalkManifest.model_validate_json((output / "walks.json").read_text(encoding="utf-8"))
    EmissionRegister.model_validate_json((output / EMISSIONS).read_text(encoding="utf-8"))
    if (output / FULL_FOLDER).exists():
        _verify_cars(output)
    return catalog


def _verify_cars(output: Path) -> None:
    """The cars are too large for the repository, so a copy may lack them, but never in part."""
    folder = output / FULL_FOLDER
    cars = RoadManifest.model_validate_json((folder / roads.MANIFEST).read_text(encoding="utf-8"))
    people = PopulationManifest.model_validate_json(
        (output / "population.json").read_text(encoding="utf-8")
    )
    if cars.population_build_id != people.build_id:
        raise sources.SourceError("the cars belong to another build of the population")
    listed = {artifact.path for artifact in cars.artifacts} | {roads.MANIFEST}
    present = {path.name for path in folder.iterdir() if not path.name.startswith(".")}
    if listed != present:
        raise sources.SourceError(f"files of the cars differ: {sorted(listed ^ present)}")
    for artifact in cars.artifacts:
        if sources.sha256(folder / artifact.path) != artifact.sha256:
            raise sources.SourceError(f"{artifact.path} does not match its checksum")


def _check_projection(report: Report) -> None:
    to_degrees = Transformer.from_crs(LV95, WGS84, always_xy=True)
    lon, lat = to_degrees.transform(*CONTROL_LV95)
    error = max(abs(lon - CONTROL_WGS84[0]), abs(lat - CONTROL_WGS84[1]))
    report.check(
        "LV95 origin maps to Bern",
        error < CONTROL_TOLERANCE_DEG,
        f"got {lon:.6f}, {lat:.6f}; off by {error:.6f}°",
    )


# --- entities ---------------------------------------------------------------------------------


def _entities(
    geo: geography.Geography,
    stations: gpd.GeoDataFrame,
    lakes: gpd.GeoDataFrame,
    routes: gpd.GeoDataFrame,
    aliases: dict[str, list[str]],
    lake_names: dict[str, list[str]],
    report: Report,
) -> list[Entity]:
    entities = [_country(geo)]

    cantons = geo.cantons
    counts = geo.municipalities.groupby("canton").size()
    for row, (bbox, center) in zip(cantons.itertuples(), _places(cantons), strict=True):
        entities.append(
            Entity(
                id=f"canton:{row.canton}",
                kind="canton",
                name=row.name,
                aliases=_aliases(row.name, [*row.names, *aliases.get(f"CH-{row.code}", [])]),
                parent_id=COUNTRY_ID,
                official_code=str(row.canton),
                abbreviation=row.code,
                dataset_id=BOUNDARIES,
                source_feature_id=row.uuid,
                bbox=bbox,
                center=center,
                municipality_count=int(counts[row.canton]),
                **_figures(row),
            )
        )

    municipalities = geo.municipalities
    for row, (bbox, center) in zip(
        municipalities.itertuples(), _places(municipalities), strict=True
    ):
        entities.append(
            Entity(
                id=f"municipality:{row.bfs}",
                kind="municipality",
                name=row.name,
                aliases=_aliases(row.name, aliases.get(str(row.bfs), [])),
                parent_id=f"canton:{row.canton}",
                official_code=str(row.bfs),
                dataset_id=BOUNDARIES,
                source_feature_id=row.uuid,
                bbox=bbox,
                center=center,
                **_figures(row),
            )
        )
    known = set(municipalities["bfs"].astype(str))
    report.count(
        "alias",
        municipalities_without_label=len(known - set(aliases)),
        labels_without_municipality=sum(
            1 for code in aliases if code.isdigit() and code not in known
        ),
    )

    for row, (bbox, center) in zip(stations.itertuples(), _places(stations), strict=True):
        passengers = row.passengers if isinstance(row.passengers, tuple) else None
        entities.append(
            Entity(
                id=f"station:{row.number}",
                kind="station",
                name=row.name,
                parent_id=f"municipality:{row.bfs}" if row.in_municipality else None,
                official_code=str(row.number),
                abbreviation=row.code if isinstance(row.code, str) else None,
                dataset_id=STOPS,
                source_feature_id=row.source_id,
                bbox=bbox,
                center=center,
                modes=row.modes,
                operator=row.operator if isinstance(row.operator, str) else None,
                passengers=PassengerCount(per_day=passengers[0], year=passengers[1])
                if passengers
                else None,
            )
        )

    named = lakes[lakes["name"].notna()]
    lake_canton = landscape.lake_cantons(named, geo.cantons)
    for row, (bbox, center) in zip(named.itertuples(), _places(named), strict=True):
        entities.append(
            Entity(
                id=f"waterbody:{row.uuid}",
                kind="waterbody",
                name=row.name,
                aliases=_aliases(
                    row.name,
                    [
                        *([row.alias] if isinstance(row.alias, str) else []),
                        *lake_names.get(row.uuid, []),
                    ],
                ),
                parent_id=f"canton:{lake_canton[row.uuid]}" if row.uuid in lake_canton else None,
                dataset_id=REGIO,
                source_feature_id=row.uuid,
                bbox=bbox,
                center=center,
                area_km2=round(row.geometry.area / 1e6, 2),
            )
        )

    for row, (bbox, center) in zip(routes.itertuples(), _places(routes), strict=True):
        entities.append(
            Entity(
                id=f"road:{row.ref}",
                kind="road",
                name=row.ref,
                aliases=[row.ref[1:]] if row.ref.startswith("H") else [],
                official_code=row.ref,
                dataset_id=REGIO,
                classification="derived",
                bbox=bbox,
                center=center,
                road_class=row.road_class,
                length_km=round(row.geometry.length / 1000, 1),
            )
        )
    return entities


def _country(geo: geography.Geography) -> Entity:
    frame = gpd.GeoDataFrame(geometry=[geo.country], crs=LV95)
    bbox, center = _places(frame)[0]
    totals = geo.cantons[["area_ha", "lake_ha", "population"]].sum()
    return Entity(
        id=COUNTRY_ID,
        kind="country",
        name="Switzerland",
        aliases=COUNTRY_ALIASES,
        official_code="CH",
        dataset_id=BOUNDARIES,
        bbox=bbox,
        center=center,
        municipality_count=len(geo.municipalities),
        **_figures(totals),
    )


def _figures(row: Any) -> dict[str, Any]:
    """Official areas in km² and density over land area."""
    land_km2 = (row.area_ha - row.lake_ha) / 100
    return {
        "population": int(row.population),
        "area_km2": round(row.area_ha / 100, 2),
        "lake_area_km2": round(row.lake_ha / 100, 2),
        "density_per_km2": round(row.population / land_km2, 1),
    }


def _aliases(name: str, candidates: list[str]) -> list[str]:
    seen = {name.casefold()}
    result = []
    for candidate in candidates:
        if candidate.casefold() not in seen:
            seen.add(candidate.casefold())
            result.append(candidate)
    return result


def _places(frame: gpd.GeoDataFrame) -> list[tuple[BBox, Position]]:
    """WGS84 bounding box and an interior point for every row."""
    degrees = to_wgs84(frame)
    centers = to_wgs84(gpd.GeoDataFrame(geometry=frame.geometry.representative_point()))
    return [
        (
            (round(b[0], 5), round(b[1], 5), round(b[2], 5), round(b[3], 5)),
            (round(point.x, 5), round(point.y, 5)),
        )
        for b, point in zip(degrees.geometry.bounds.to_numpy(), centers.geometry, strict=True)
    ]


def _check_entities(entities: list[Entity], report: Report) -> None:
    ids = [entity.id for entity in entities]
    report.check(
        "entity ids are unique", len(ids) == len(set(ids)), f"{len(ids) - len(set(ids))} duplicates"
    )
    orphans = [e.id for e in entities if e.parent_id is not None and e.parent_id not in set(ids)]
    report.check("entity parents exist", not orphans, f"{len(orphans)} orphans")
    report.count("entity", **pd.Series([entity.kind for entity in entities]).value_counts())


# --- tile layers ------------------------------------------------------------------------------


def _geography_layers(geo: geography.Geography) -> list[TileLayer]:
    shared = [
        f"Simplified as one coverage with a tolerance of {BOUNDARY_TOLERANCE_M:g} m, "
        "so neighbours keep the same border"
    ]
    dissolved = [*shared, "Dissolved from communes, cantonal lake areas and shared communal land"]
    cantons = gpd.GeoDataFrame(
        {
            "id": "canton:" + geo.cantons["canton"].astype(str),
            "name": geo.cantons["name"],
            "abbreviation": geo.cantons["code"],
        },
        geometry=geo.cantons.geometry,
        crs=LV95,
    )
    municipalities = gpd.GeoDataFrame(
        {
            "id": "municipality:" + geo.municipalities["bfs"].astype(str),
            "name": geo.municipalities["name"],
            "density": [
                _figures(row)["density_per_km2"] for row in geo.municipalities.itertuples()
            ],
        },
        geometry=geo.municipalities.geometry,
        crs=LV95,
    )
    country = gpd.GeoDataFrame({"id": [COUNTRY_ID]}, geometry=[geo.country], crs=LV95)
    level_zoom = {"country": 5, "canton": 5, "municipality": 7}
    return [
        TileLayer("country", country, [BOUNDARIES], dissolved),
        TileLayer("canton", cantons, [BOUNDARIES, COMMUNES], dissolved),
        TileLayer(
            "canton_label",
            _inner_centers(cantons),
            [BOUNDARIES, COMMUNES],
            ["Centre of the largest inner circle"],
        ),
        TileLayer(
            "municipality",
            municipalities,
            [BOUNDARIES],
            [*shared, "Density is population divided by area without lakes"],
        ),
        TileLayer(
            "border",
            geo.borders,
            [BOUNDARIES],
            [*shared, "Each border drawn once, at its highest level"],
            lambda row: level_zoom[row.level],
        ),
    ]


def _inner_centers(polygons: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    """Label points well inside each polygon. `get_point(…, 0)` is the centre of the circle."""
    tolerance = polygons.geometry.area.pow(0.5).to_numpy() / 50
    circles = shapely.maximum_inscribed_circle(polygons.geometry.values, tolerance=tolerance)
    return polygons.set_geometry(
        gpd.GeoSeries(shapely.get_point(circles, 0), index=polygons.index, crs=LV95)
    )


def _landscape_layers(
    lakes: gpd.GeoDataFrame,
    rivers: gpd.GeoDataFrame,
    cover: gpd.GeoDataFrame,
    places: gpd.GeoDataFrame,
) -> list[TileLayer]:
    clipped = "Clipped to Switzerland"
    lake_layer = gpd.GeoDataFrame(
        {
            "id": "waterbody:" + lakes["uuid"],
            "name": lakes["name"],
            "area": (lakes.geometry.area / 1e6).round(2),
        },
        geometry=lakes.geometry,
        crs=LV95,
    )
    named = lake_layer[lake_layer["name"].notna()]
    return [
        TileLayer(
            "landcover",
            cover,
            [REGIO],
            [clipped, "Small patches appear only at higher zoom"],
            lambda row: landscape.area_zoom(row.area),
        ),
        TileLayer(
            "lake",
            lake_layer,
            [REGIO],
            ["Lakes that touch Switzerland, kept whole across the border"],
            lambda row: landscape.area_zoom(row.area),
        ),
        TileLayer(
            "lake_label",
            _inner_centers(named),
            [REGIO],
            ["Centre of the largest inner circle"],
            lambda row: landscape.area_zoom(row.area / 4),
        ),
        TileLayer(
            "river",
            rivers,
            [REGIO],
            [clipped, "Underground sections and lake axes removed"],
            lambda row: landscape.RIVER_ZOOM[row.size],
        ),
        TileLayer(
            "place",
            places,
            [REGIO],
            ["Points inside Switzerland"],
            lambda row: landscape.place_zoom(row),
        ),
    ]


def _mobility_layers(
    rail: gpd.GeoDataFrame, stops: gpd.GeoDataFrame, roads: gpd.GeoDataFrame
) -> list[TileLayer]:
    rail_layer = gpd.GeoDataFrame(
        {
            "id": "rail:" + rail["source_id"],
            **{
                column: rail[column]
                for column in [
                    "from_name",
                    "to_name",
                    "operator",
                    "operator_code",
                    "gauge",
                    "electrification",
                    "tracks",
                    "length_km",
                    "network",
                ]
            },
        },
        geometry=rail.geometry,
        crs=LV95,
    )

    def points(frame: gpd.GeoDataFrame, prefix: str) -> gpd.GeoDataFrame:
        return gpd.GeoDataFrame(
            {
                "id": prefix + frame["number"].astype(str),
                "name": frame["name"],
                "rank": frame["rank"],
                "modes": frame["modes"].str.join(", "),
                "operator": frame["operator"],
                "municipality": frame["municipality"].where(frame["in_municipality"]),
            },
            geometry=frame.geometry,
            crs=LV95,
        )

    station_zoom = {1: 5, 2: 7, 3: 8, 4: 9}
    road_zoom = {"motorway": 5, "expressway": 6, "main": 7, "connecting": 9}
    road_layer = roads.assign(
        ref=roads["refs"].str.strip(";").str.split(";").str[0].replace("", None)
    )
    return [
        TileLayer(
            "road",
            road_layer,
            [REGIO],
            ["Merged by class, tunnel and route number", "Clipped to Switzerland"],
            lambda row: max(road_zoom[row.road_class], 11 if row.ramp else 0),
        ),
        TileLayer(
            "rail",
            rail_layer,
            [RAIL, STOPS],
            [
                "Operator names joined by operator number",
                "Rail, tram or metro derived from the stops each operator serves",
            ],
            lambda row: 5 if row.network == "rail" else 9,
        ),
        TileLayer(
            "stop",
            points(stops[~stops["is_rail"]], "stop:"),
            [STOPS],
            ["Licensed passenger stops in Switzerland that trains do not serve"],
            11,
        ),
        TileLayer(
            "station",
            points(stops[stops["is_rail"]], "station:"),
            [STOPS, PASSENGERS],
            ["Passenger stops served by train, rack railway or metro", "Ranked by passenger count"],
            lambda row: station_zoom[row.rank],
        ),
    ]


def _street_layer(frame: gpd.GeoDataFrame) -> TileLayer:
    return TileLayer(
        "street",
        frame,
        [LANDSCAPE],
        [
            "Clipped to Switzerland",
            "Pieces between two junctions that read the same are joined",
            "Large roads from zoom 11, streets from 12, tracks and paths from 13",
            "Shown wherever mapped; whether a walk may use a line is decided separately",
        ],
        streets.first_zoom,
        numbered=True,
    )


def _car_roads(frame: gpd.GeoDataFrame, work: Path, target: Path) -> None:
    """Roads a simulated car may use. The number of a line is its row in `network.bin`."""
    layer = TileLayer("car_road", frame, [roads.ROADS], [], road_files.first_zoom, numbered=True)
    tiles.build(
        "roads", [layer], work, target / "roads.pmtiles",
        min_zoom=road_files.MIN_ZOOM, max_zoom=road_files.MAX_ZOOM,
    )  # fmt: skip


def _build_tileset(
    name: str,
    layers: list[TileLayer],
    work: Path,
    target: Path,
    *,
    min_zoom: int = MIN_ZOOM,
    max_zoom: int = MAX_ZOOM,
) -> list[LayerInfo]:
    lowest = tiles.build(
        name, layers, work, target / f"{name}.pmtiles", min_zoom=min_zoom, max_zoom=max_zoom
    )
    kinds: dict[int, Literal["point", "line", "polygon"]] = {0: "point", 1: "line", 2: "polygon"}
    return [
        LayerInfo(
            id=layer.id,
            tileset=name,
            geometry=kinds[int(shapely.get_dimensions(layer.frame.geometry.iloc[0]))],
            feature_count=len(layer.frame),
            dataset_ids=layer.dataset_ids,
            min_zoom=lowest[layer.id],
            max_zoom=max_zoom,
            transformations=layer.transformations,
        )
        for layer in layers
    ]


# --- files ------------------------------------------------------------------------------------


def _fallback(geo: geography.Geography, lakes: gpd.GeoDataFrame) -> dict[str, Any]:
    """Cantons and large lakes, small enough to draw when vector tiles cannot be read."""
    cantons = gpd.GeoDataFrame(
        {
            "id": "canton:" + geo.cantons["canton"].astype(str),
            "kind": "canton",
            "name": geo.cantons["name"],
        },
        geometry=simplify_coverage(geo.cantons.geometry.values, FALLBACK_TOLERANCE_M),
        crs=LV95,
    )
    large = lakes[lakes.geometry.area > 5e6]
    water = gpd.GeoDataFrame(
        {"id": "waterbody:" + large["uuid"], "kind": "waterbody", "name": large["name"]},
        geometry=large.geometry.simplify(FALLBACK_TOLERANCE_M),
        crs=LV95,
    )
    features = pd.concat([cantons, water], ignore_index=True) if len(water) else cantons
    degrees = to_wgs84(features)
    degrees.geometry = shapely.set_precision(degrees.geometry.values, 1e-5)
    document: dict[str, Any] = json.loads(degrees.to_json(drop_id=True))
    document.pop("crs", None)
    return document


def _dataset(source: Source) -> DatasetManifest:
    return DatasetManifest(
        id=source.id,
        title=source.title,
        publisher=source.publisher,
        source_url=source.landing_page,
        license=source.license,
        license_url=source.license_url,
        attribution=source.attribution,
        classification=source.classification,
        version=source.version,
        reference_date=source.reference_date,
        retrieved_at=source.retrieved_at,
        source_crs=source.crs,
        coverage=source.coverage,
        limitations=source.limitations,
        sha256=source.sha256,
    )


def _artifact(path: Path) -> Artifact:
    formats: dict[str, Literal["pmtiles", "json", "geojson", "columns"]] = {
        ".pmtiles": "pmtiles",
        ".json": "json",
        ".geojson": "geojson",
        ".bin": "columns",
    }
    return Artifact(
        path=path.name,
        format=formats[path.suffix],
        size_bytes=path.stat().st_size,
        sha256=sources.sha256(path),
    )


def _write_emissions(target: Path, manifest: dict[str, Source], inputs: dict[str, Path]) -> None:
    register = emissions.register(manifest[emissions.ENERGY], inputs[emissions.ENERGY])
    _write_json(target / EMISSIONS, register.model_dump(by_alias=True))


def _write_json(path: Path, document: Any, indent: int | None = None) -> None:
    separators = None if indent else (",", ":")
    path.write_text(
        json.dumps(document, ensure_ascii=False, indent=indent, separators=separators) + "\n",
        encoding="utf-8",
    )
