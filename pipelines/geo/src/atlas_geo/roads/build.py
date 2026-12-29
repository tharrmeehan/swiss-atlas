"""Runs the road part of the build and describes the result in `roads.json`."""

import hashlib
import json
from collections.abc import Mapping
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import shapely

from atlas_geo import sources
from atlas_geo.adapters import osm, tlm3d
from atlas_geo.contracts import (
    PopulationAssumption,
    RoadCheckpoint,
    RoadComparison,
    RoadExclusion,
    RoadManifest,
    RoadNetworkInfo,
    RoadShard,
    Source,
)
from atlas_geo.geometry import LV95, to_wgs84
from atlas_geo.population.build import CHECKPOINTS, Model
from atlas_geo.population.config import SEED
from atlas_geo.report import Report
from atlas_geo.roads import anchors, config, export, graph, profile, queue, search, tours
from atlas_geo.roads.config import DRIVING, UNRESOLVED, Assumptions, Region
from atlas_geo.roads.tours import MINUTE_MS

ROADS = "osm.switzerland"
BUILDINGS = "swisstopo.swisstlm3d"
DATASETS = [ROADS, BUILDINGS]
# Free-flow times are the same all day, so one bucket is enough.
COST_POLICY = "quickest/free-flow/all-day"
# Share of streets among buildings that must be joined to the rest, both ways.
CONNECTED_SHARE = 0.95
# Trips that wanted a car and got no usable route.
UNRESOLVED_SHARE = 0.10
WINDOW_MINUTES = 15


@dataclass(frozen=True)
class Result:
    manifest: RoadManifest
    layer: gpd.GeoDataFrame


def members(region: Region, communes: gpd.GeoDataFrame) -> Any:
    """Which rows of `communes` (columns `bfs` and `canton`) belong to the region."""
    return (communes["canton"].isin(region.cantons) | communes["bfs"].isin(region.communes)).values


def region_bbox(area: Any, buffer_m: float) -> tuple[Any, osm.BBox]:
    """The box roads are read in, in LV95 and in degrees."""
    west, south, east, north = area.bounds
    box = shapely.box(west - buffer_m, south - buffer_m, east + buffer_m, north + buffer_m)
    west, south, east, north = to_wgs84(gpd.GeoDataFrame(geometry=[box], crs=LV95)).total_bounds
    return box, (float(west), float(south), float(east), float(north))


def build(
    region: Region,
    inputs: Mapping[str, Path],
    manifest: Mapping[str, Source],
    municipalities: gpd.GeoDataFrame,
    country: Any,
    model: Model,
    population_build_id: str,
    walked: Any,
    work: Path,
    target: Path,
    report: Report,
) -> Result:
    """Write `roads.bin` and one file of routes per part of the day into `target`."""
    assumptions = Assumptions()
    of_region = municipalities[members(region, municipalities)].set_index("bfs")
    area = shapely.union_all(of_region.geometry.values)
    shapely.prepare(area)
    box, degrees = region_bbox(area, region.buffer_m)
    network = graph.build(_roads(inputs[ROADS], degrees, work), assumptions)
    segments = network.segments
    # Abroad the extract ends somewhere behind the border, so a route there proves nothing.
    shapely.prepare(country)
    at_edge = ~shapely.contains_properly(
        shapely.buffer(box, -assumptions.edge_strip_m), segments.lines
    ) | ~shapely.intersects(country, segments.lines)

    zones = model.zones
    in_region = np.zeros(zones.outside + 1, dtype=np.bool_)
    in_region[: zones.communes] = np.isin(zones.bfs, of_region.index)
    places = anchors.find(
        network,
        [
            of_region.geometry[number] if inside else None
            for number, inside in zip(zones.bfs, in_region[: zones.communes], strict=True)
        ],
        tlm3d.buildings(inputs[BUILDINGS], area),
        assumptions,
    )
    report.count("road_network", **network.counts)
    report.count("road_places", **places.counts)
    settled = places.counts["connected_share_built_up"]
    report.check(
        "roads among buildings are joined to the rest, both ways",
        settled >= CONNECTED_SHARE,
        f"{settled:.2%} of {places.counts['built_up_km']} km, {CONNECTED_SHARE:.0%} needed",
    )
    report.raise_on_failure()

    trips = tours.demand(model.population, model.schedule, in_region)
    plan = tours.plan(
        trips, model.population, in_region, walked, places, network, at_edge,
        work / "routes", COST_POLICY, assumptions, SEED,
    )  # fmt: skip
    _check(plan, trips, model, network, in_region, report)
    duration = search.driving_ms(network, plan.routes) + plan.routes.lost
    distance = _per_route(plan, search.metres(network, plan.routes))
    inside = export.inside(segments, area)
    numbering = export.number(segments, inside, plan)
    limited, comparison = _limited(region, network, numbering, plan, duration, report)

    counts = np.bincount(plan.status, minlength=len(config.STATUSES))
    identity = _build_id(region, network, assumptions, population_build_id, plan)
    header = {"buildId": identity, "populationBuildId": population_build_id}
    export.write(segments, numbering, plan, distance, limited, header, target / export.FILE)
    latest = plan.arrival if limited is None else np.maximum(plan.arrival, limited.arrival)
    shards = export.write_shards(numbering, plan, latest, header, target)
    report.count(
        "road_drives",
        **dict(zip(config.STATUSES, counts, strict=True)),
        routes_distinct_pairs=plan.counts["routes_distinct_pairs"],
        cars=len(plan.household),
        segments_used=numbering.used,
        segments_published=len(numbering.rows),
        traversals=len(plan.routes.edge),
    )
    bounds = to_wgs84(gpd.GeoDataFrame(geometry=[area], crs=LV95)).total_bounds
    middle = shapely.line_interpolate_point(
        segments.lines[plan.routes.edge[plan.routes.first[:-1]] >> 1], 0.5, normalized=True
    )
    centre = to_wgs84(
        gpd.GeoDataFrame(
            geometry=[shapely.Point(np.median(shapely.get_coordinates(middle), axis=0))], crs=LV95
        )
    ).geometry
    wait = plan.planned_arrival - plan.arrival
    west, south, east, north = (round(float(value), 5) for value in bounds)
    described = RoadManifest(
        schema_version="1.0",
        path=export.FILE,
        build_id=identity,
        population_build_id=population_build_id,
        network_dataset_id=ROADS,
        network_version=manifest[ROADS].version,
        network_digest=network.digest[:16],
        profile_version=config.PROFILE_VERSION,
        scenario_version=config.SCENARIO_VERSION,
        cost_policy=COST_POLICY,
        seed=str(SEED),
        classification="synthetic",
        region=region.id,
        area=[f"canton:{number}" for number in region.cantons]
        + [f"municipality:{number}" for number in region.communes],
        communes=len(of_region),
        buffer_m=round(region.buffer_m),
        bbox=(west, south, east, north),
        center=(round(centre.x[0], 5), round(centre.y[0], 5)),
        statuses=list(config.STATUSES),
        unresolved=[config.STATUSES[code] for code in UNRESOLVED],
        kinds=list(profile.KIND_ORDER),
        dataset_ids=DATASETS,
        assumptions=[
            PopulationAssumption(id=name, value=_shown(value), note=config.NOTES[name])
            for name, value in asdict(assumptions).items()
        ],
        rules=list(config.RULES),
        resident_records=int(in_region[model.population.zone].sum()),
        trips=len(trips.trip),
        by_status=counts.tolist(),
        cars=len(plan.household),
        drivers=len(np.unique(trips.person[plan.row])),
        journeys=len(plan.row),
        traversals=len(plan.routes.edge),
        segments=len(numbering.rows),
        segments_used=numbering.used,
        vehicle_km=round(float(distance.sum()) / 1000, 1),
        distance_m=_spread(distance),
        drive_s=_spread((plan.arrival - plan.departure) / 1000),
        wait_s=_spread(wait / 1000),
        network=RoadNetworkInfo(
            segments=network.counts["segments"],
            nodes=network.counts["nodes"],
            length_km=network.counts["length_km"],
            connected_share=network.counts["connected_share"],
            connected_share_built_up=settled,
            limit_share=network.counts["limit_share"],
            blocking_points=network.counts["blocking_points"],
            turn_rules=network.counts["turn_rules"],
            excluded=[
                RoadExclusion(reason=reason, length_km=length)
                for reason, length in network.counts["excluded_km"].items()
            ],
        ),
        window_minutes=WINDOW_MINUTES,
        shards=[
            RoadShard(path=name, start_minute=start, end_minute=end, journeys=count)
            for name, start, end, count in shards
        ],
        comparison=comparison,
        checkpoints=[_checkpoint(plan, network, duration, minute) for minute in CHECKPOINTS],
    )
    return Result(described, export.layer(segments, numbering))


def _roads(source: Path, degrees: osm.BBox, work: Path) -> osm.RoadData:
    """Read the region, and keep the cut for the next build. Reading the country takes a minute."""
    box = "/".join(f"{value:.6f}" for value in degrees)
    # A reader that looks for something else needs a new cut.
    reader = sources.sha256(Path(osm.__file__))
    name = hashlib.sha256(f"{sources.sha256(source)}/{reader}/{box}".encode()).hexdigest()[:16]
    cut = work / "osm" / f"{name}.osm.pbf"
    if cut.exists():
        return osm.read(cut, degrees)
    data = osm.read(source, degrees)
    osm.write(data, cut)
    # The cut stores positions as the source does, so both ways of reading give the same numbers.
    return data


def _check(
    plan: tours.Plan,
    trips: tours.Demand,
    model: Model,
    network: graph.RoadNetwork,
    in_region: Any,
    report: Report,
) -> None:
    """Look at the finished plan again, without the code that made it."""
    people, schedule = model.population, model.schedule
    counts = np.bincount(plan.status, minlength=len(config.STATUSES))
    expected = int(in_region[people.zone[schedule.person]].sum())
    report.check(
        "every trip of the region has one outcome",
        int(counts.sum()) == expected == len(np.unique(trips.trip)),
        f"{counts.sum()} of {expected} trips",
    )
    wanted = counts[DRIVING] + counts[list(UNRESOLVED)].sum()
    lost = counts[list(UNRESOLVED)].sum() / max(int(wanted), 1)
    report.check(
        "few trips that want a car have no usable route",
        bool(lost <= UNRESOLVED_SHARE),
        f"{lost:.2%}, at most {UNRESOLVED_SHARE:.0%}",
    )
    report.check("somebody drives", bool(len(plan.row)), f"{len(plan.row)} journeys")
    report.raise_on_failure()

    # Follow every car through its day.
    order = np.lexsort((plan.departure, plan.car))
    car, person = plan.car[order], trips.person[plan.row][order]
    routes = plan.routes
    begin, end = search.shares(routes)
    edge, at = routes.edge, routes.first
    drawn_begin = np.where(edge & 1, search.SHARE - begin, begin)
    drawn_end = np.where(edge & 1, search.SHARE - end, end)
    start = np.column_stack([edge[at[:-1]] >> 1, drawn_begin[at[:-1]]])[order]
    stop = np.column_stack([edge[at[1:] - 1] >> 1, drawn_end[at[1:] - 1]])[order]
    new = np.r_[True, car[1:] != car[:-1]]
    last = np.r_[new[1:], True]
    stays = ~new[1:]
    moved = (start[1:] != stop[:-1]).any(axis=1) & stays
    home = start[np.flatnonzero(new)]
    report.check(
        "every car starts where it was left and ends the day at home",
        not moved.any() and bool((stop[last] == home).all()),
        f"{moved.sum()} jumps",
    )
    planned = plan.planned_arrival[order]
    overlap = (plan.departure[order][1:] < planned[:-1]) & stays
    report.check("no car is used twice at once", not overlap.any(), f"{overlap.sum()} overlaps")
    report.check(
        "cars stay in their household",
        bool((people.household[person] == plan.household[car]).all()),
        f"{len(plan.household)} cars",
    )
    late = plan.arrival > plan.planned_arrival
    report.check("nobody arrives after the plan", not late.any(), f"{late.sum()} late")

    follows = np.ones(len(edge), dtype=np.bool_)
    follows[at[1:] - 1] = False
    here = np.flatnonzero(follows)
    gap = network.head[edge[here]] != network.tail[edge[here + 1]]
    allowed = network.segments.allowed.reshape(-1)[edge]
    report.check(
        "routes have no gap and follow every one-way street",
        not gap.any() and bool(allowed.all()),
        f"{gap.sum()} gaps, {(~allowed).sum()} against the direction",
    )


def _limited(
    region: Region,
    network: graph.RoadNetwork,
    numbering: export.Numbering,
    plan: tours.Plan,
    duration: Any,
    report: Report,
) -> tuple[queue.Run | None, RoadComparison | None]:
    """The same cars on the same routes, with a limit at the outlets of one place."""
    place = region.bottleneck
    if place is None:
        return None, None
    rows = np.flatnonzero(np.isin(network.segments.way, place.ways))
    edges = np.r_[rows * 2, rows * 2 + 1]
    routes = plan.routes
    run = queue.simulate(
        routes.first, routes.edge, duration, plan.departure, plan.car, edges,
        place.vehicles_per_hour,
    )  # fmt: skip
    late = run.arrival > plan.planned_arrival
    moved = run.departure > plan.departure
    # Otherwise residents would be somewhere else in this run, and two plans would be needed.
    report.check(
        f"cars that wait at {place.name} still arrive by the plan",
        not late.any() and not moved.any(),
        f"{late.sum()} late, {moved.sum()} later departures",
    )
    extra = run.arrival - plan.arrival
    passing = np.unique(run.journey)
    delayed = extra[passing]
    outlets = np.unique(run.edge)
    report.count(
        "road_bottleneck",
        journeys_through=len(passing),
        journeys_waiting=int((extra > 0).sum()),
        total_wait_s=round(int(run.delay.sum()) / 1000),
    )
    return run, RoadComparison(
        name=place.name,
        vehicles_per_hour=place.vehicles_per_hour,
        headway_s=round(queue.HOUR_MS / place.vehicles_per_hour / 1000, 1),
        outlets=numbering.edges(outlets).tolist(),
        journeys=len(plan.row),
        journeys_through=len(passing),
        journeys_waiting=int((extra > 0).sum()),
        completed_free=len(plan.row),
        completed_limited=len(run.arrival),
        late=int(late.sum()),
        moved_departures=int(moved.sum()),
        median_extra_s=round(float(np.median(extra)) / 1000, 1),
        p95_extra_s=round(float(np.percentile(extra, 95)) / 1000, 1),
        median_extra_through_s=round(float(np.median(delayed)) / 1000, 1) if len(passing) else 0.0,
        p95_extra_through_s=round(float(np.percentile(delayed, 95)) / 1000, 1)
        if len(passing)
        else 0.0,
        longest_wait_s=round(int(run.delay.max(initial=0)) / 1000, 1),
        total_wait_s=round(int(run.delay.sum()) / 1000, 1),
        most_waiting=queue.most_waiting(run),
    )


def _checkpoint(
    plan: tours.Plan, network: graph.RoadNetwork, duration: Any, minute: int
) -> RoadCheckpoint:
    """Counted from the plain lists, so that the reader has something independent to agree with."""
    now = minute * MINUTE_MS
    routes = plan.routes
    entered = export.entries(routes.first, plan.departure, duration)
    moving = search.driving_ms(network, routes)
    window = (entered > now - WINDOW_MINUTES * MINUTE_MS) & (entered <= now)
    # Metres grow evenly while a car moves, and not while it stands at a junction.
    part = np.clip((now - entered) / np.maximum(moving, 1), 0, 1)
    return RoadCheckpoint(
        minute=minute,
        driving=int(((plan.departure <= now) & (now < plan.arrival)).sum()),
        early=int(((plan.arrival <= now) & (now < plan.planned_arrival)).sum()),
        entries=int(window.sum()),
        vehicle_km=round(float((search.metres(network, routes) * part).sum()) / 1000, 3),
    )


def _per_route(plan: tours.Plan, values: Any) -> Any:
    owner = np.repeat(np.arange(len(plan.row)), np.diff(plan.routes.first))
    return np.bincount(owner, values, len(plan.row))


def _spread(values: Any) -> tuple[int, int, int]:
    low, middle, high = np.percentile(values, [5, 50, 95]).round().astype(int).tolist()
    return low, middle, high


def _shown(value: Any) -> str:
    if isinstance(value, dict):
        return ", ".join(f"{key.replace('_', ' ')}: {share:g}" for key, share in value.items())
    return f"{value:g}"


def _build_id(
    region: Region,
    network: graph.RoadNetwork,
    assumptions: Assumptions,
    population: str,
    plan: tours.Plan,
) -> str:
    """Changes with everything that decides who drives where and when.

    The plan itself is part of it. Files of two builds must never fit together by accident, whatever
    made them differ: another walk, another building, another line of code.
    """
    drives = hashlib.sha256()
    routes = plan.routes
    for part in (plan.status, plan.row, plan.car, plan.departure, plan.arrival,
                 routes.first, routes.edge, routes.lost, *search.shares(routes)):  # fmt: skip
        drives.update(np.asarray(part, dtype=np.int64).tobytes())
    parts = {
        "scenario": config.SCENARIO_VERSION,
        "profile": config.PROFILE_VERSION,
        "policy": COST_POLICY,
        "region": asdict(region),
        "network": network.digest,
        "assumptions": asdict(assumptions),
        "population": population,
        "seed": SEED,
        "drives": drives.hexdigest(),
    }
    return hashlib.sha256(json.dumps(parts, sort_keys=True).encode()).hexdigest()[:8]
