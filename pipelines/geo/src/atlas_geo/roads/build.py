"""Runs the road part of the build: every car of the country on one weekday."""

import hashlib
import json
import shutil
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import geopandas as gpd
import numba
import numpy as np
import shapely

from atlas_geo import sources
from atlas_geo.adapters import osm, tlm3d
from atlas_geo.contracts import (
    Artifact,
    PopulationAssumption,
    RoadCheckpoint,
    RoadComparison,
    RoadExclusion,
    RoadFit,
    RoadHour,
    RoadJams,
    RoadManifest,
    RoadNetworkInfo,
    RoadPeople,
    RoadStation,
    Source,
)
from atlas_geo.geometry import LV95, to_wgs84
from atlas_geo.population import export as people_files
from atlas_geo.population.build import CHECKPOINTS, Model
from atlas_geo.population.config import SEED
from atlas_geo.population.draws import uniform
from atlas_geo.report import Report
from atlas_geo.roads import (
    anchors,
    config,
    counts,
    drivers,
    export,
    graph,
    profile,
    search,
    survey,
    traffic,
)
from atlas_geo.roads.config import Assumptions, Region
from atlas_geo.roads.search import Delays, Routes, delay_at
from atlas_geo.roads.traffic import HOUR_MS

ROADS = "osm.switzerland"
BUILDINGS = "swisstopo.swisstlm3d"
DATASETS = [ROADS, BUILDINGS, *survey.DATASETS, counts.COUNTS]
MANIFEST, PEOPLE = "full.json", "people.bin"
# Share of streets among buildings that must be joined to the rest, both ways.
CONNECTED_SHARE = 0.95
# Largest gap to a published margin of the survey, for groups with enough drives to tell.
FIT_TOLERANCE = 0.05
FIT_LEAST = 20_000
LOST_SHARE = 0.01
MINUTE_MS = 60_000
# A wait shorter than this does not count as one in the summary, nor send anybody elsewhere.
_NOTICED_MS = 60_000
_ANNOYING_MS = 10_000


def region_bbox(area: Any, buffer_m: float) -> osm.BBox:
    """The box roads are read in, in degrees."""
    west, south, east, north = area.bounds
    box = shapely.box(west - buffer_m, south - buffer_m, east + buffer_m, north + buffer_m)
    west, south, east, north = to_wgs84(gpd.GeoDataFrame(geometry=[box], crs=LV95)).total_bounds
    return float(west), float(south), float(east), float(north)


def members(region: Region, communes: gpd.GeoDataFrame) -> Any:
    """Which rows of `communes` (columns `bfs` and `canton`) belong to the region."""
    if region.everywhere:
        return np.ones(len(communes), dtype=np.bool_)
    return (communes["canton"].isin(region.cantons) | communes["bfs"].isin(region.communes)).values


def key(region: Region, manifest: Mapping[str, Source], population: str) -> str:
    """Names everything that decides the result: sources, numbers and the code itself."""
    code = hashlib.sha256()
    for file in sorted(Path(__file__).parent.glob("*.py")):
        code.update(file.read_bytes())
    for file in (Path(osm.__file__), Path(people_files.__file__)):
        code.update(file.read_bytes())
    parts = {
        "region": asdict(region),
        "assumptions": asdict(Assumptions()),
        "population": population,
        "sources": [manifest[name].sha256 for name in DATASETS],
        "code": code.hexdigest(),
    }
    return hashlib.sha256(json.dumps(parts, sort_keys=True).encode()).hexdigest()[:16]


def build(
    region: Region,
    inputs: Mapping[str, Path],
    manifest: Mapping[str, Source],
    municipalities: gpd.GeoDataFrame,
    country: Any,
    model: Model,
    population_build_id: str,
    tiles: Callable[[gpd.GeoDataFrame, Path], None],
    work: Path,
    target: Path,
    report: Report,
) -> RoadManifest:
    """Write the folder `target`. An earlier result with the same inputs and code is used again."""
    stored = work / "cars" / key(region, manifest, population_build_id)
    if not (stored / MANIFEST).exists():
        shutil.rmtree(work / "cars", ignore_errors=True)
        partial = stored.with_suffix(".part")
        partial.mkdir(parents=True)
        own = Report()
        described = _build(
            region, inputs, manifest, municipalities, country, model, population_build_id,
            tiles, work, partial, own,
        )  # fmt: skip
        own.write(partial / "report.json")
        own.raise_on_failure()
        (partial / MANIFEST).write_text(
            json.dumps(
                described.model_dump(by_alias=True), ensure_ascii=False, separators=(",", ":")
            )
            + "\n",
            encoding="utf-8",
        )
        partial.replace(stored)
    shutil.copytree(stored, target, ignore=shutil.ignore_patterns("report.json"))
    report.merge(json.loads((stored / "report.json").read_text(encoding="utf-8")))
    return RoadManifest.model_validate_json((target / MANIFEST).read_text(encoding="utf-8"))


def _build(
    region: Region,
    inputs: Mapping[str, Path],
    manifest: Mapping[str, Source],
    municipalities: gpd.GeoDataFrame,
    country: Any,
    model: Model,
    population_build_id: str,
    tiles: Callable[[gpd.GeoDataFrame, Path], None],
    work: Path,
    target: Path,
    report: Report,
) -> RoadManifest:
    assumptions = Assumptions()
    of_region = municipalities[members(region, municipalities)].set_index("bfs")
    area = shapely.union_all(of_region.geometry.values)
    shapely.prepare(area)
    network = graph.build(
        _roads(inputs[ROADS], region_bbox(area, region.buffer_m), work), assumptions
    )
    segments = network.segments
    report.count("road_network", **network.counts)

    zones = model.zones
    in_region = np.zeros(zones.outside + 1, dtype=np.bool_)
    in_region[: zones.communes] = np.isin(zones.bfs, of_region.index)
    places = anchors.find(
        network,
        [
            of_region.geometry[number] if inside else None
            for number, inside in zip(zones.bfs, in_region[: zones.communes], strict=True)
        ],
        _buildings(inputs[BUILDINGS], area, work),
        assumptions,
    )
    report.count("road_places", **places.counts)
    settled = places.counts["connected_share_built_up"]
    report.check(
        "roads among buildings are joined to the rest, both ways",
        settled >= CONNECTED_SHARE,
        f"{settled:.2%} of {places.counts['built_up_km']} km, {CONNECTED_SHARE:.0%} needed",
    )
    report.raise_on_failure()

    middle = shapely.get_coordinates(
        shapely.line_interpolate_point(segments.lines, 0.5, normalized=True)
    ).astype(np.float32)
    trips = drivers.trips(model.population, model.schedule, in_region, places, middle, SEED)
    figures = survey.load(inputs, zones, assumptions.adults_among_15_to_24)
    drives, day = _settle(
        network,
        trips,
        lambda loss: drivers.choose(
            trips, model.population, zones, model.targets, figures, in_region, loss,
            assumptions, SEED,
        ),
        len(in_region),
        model.population.key,
        assumptions,
        report,
    )  # fmt: skip
    report.count("road_drivers", **drives.counts)
    _check(network, trips, drives, day, region, report)

    entries = traffic.entries(network, day.routes, day.start, day.delays)
    stations, published = counts.compare(network, inputs[counts.COUNTS], entries)
    limits = traffic.capacity(network, assumptions)
    numbering = export.number(segments, export.inside(segments, area), entries)
    order = export.turns(
        day.routes, len(segments) * 2, export.choices(network.edge, network.first, len(limits))
    )
    identity = _build_id(day, population_build_id)
    header = {"buildId": identity, "populationBuildId": population_build_id}
    export.write_network(segments, numbering, order, limits, header, target / export.NETWORK)
    person, trip = trips.person[drives.row], trips.number[drives.row]
    hours = export.write_cars(
        day.routes, order, numbering, person, trip, day.start, day.arrival, header, target
    )
    delayed = export.write_delays(day.delays, numbering, header, target / export.DELAYS)
    used = {hour: name for name, hour in export.write_use(entries, numbering, header, target)}
    driven = np.zeros(len(model.schedule.departure), np.uint8)
    driven[trips.row[drives.row]] = 1
    offsets, first_person = people_files.write_people(
        zones.communes, model.population, model.role, model.places, model.schedule, driven,
        population_build_id, target / PEOPLE,
    )  # fmt: skip
    tiles(export.layer(segments, numbering), target)

    owner = np.repeat(np.arange(len(drives.row)), np.diff(day.routes.first))
    distance = np.bincount(owner, search.metres(network, day.routes), len(drives.row))
    del owner
    report.count(
        "road_day",
        traversals=len(day.routes.edge),
        segments_used=numbering.used,
        segments_published=len(numbering.rows),
        vehicle_km=round(float(distance.sum()) / 1000),
    )
    west, south, east, north = (
        round(float(value), 5)
        for value in to_wgs84(gpd.GeoDataFrame(geometry=[area], crs=LV95)).total_bounds
    )
    centre = to_wgs84(
        gpd.GeoDataFrame(
            geometry=[shapely.Point(np.median(middle[segments.kind >= 4], axis=0))], crs=LV95
        )
    ).geometry
    late = trips.arrival[drives.row].astype(np.int64) * MINUTE_MS
    waited = day.waited
    comparison = counts.summary(stations)
    report.count("road_counts", published=published, **comparison)
    return RoadManifest(
        schema_version="2.0",
        build_id=identity,
        population_build_id=population_build_id,
        network_dataset_id=ROADS,
        network_version=manifest[ROADS].version,
        network_digest=network.digest[:16],
        profile_version=config.PROFILE_VERSION,
        scenario_version=config.SCENARIO_VERSION,
        seed=str(SEED),
        classification="synthetic",
        region=region.id,
        area=["country:CH"]
        if region.everywhere
        else [f"canton:{number}" for number in region.cantons]
        + [f"municipality:{number}" for number in region.communes],
        communes=len(of_region),
        bbox=(west, south, east, north),
        center=(round(centre.x[0], 5), round(centre.y[0], 5)),
        kinds=list(profile.KIND_ORDER),
        dataset_ids=DATASETS,
        assumptions=[
            PopulationAssumption(id=name, value=_shown(value), note=config.NOTES[name])
            for name, value in asdict(assumptions).items()
        ],
        rules=list(config.RULES),
        residents=int(in_region[model.population.zone].sum()),
        trips=len(trips.row),
        drives=len(drives.row),
        drivers=drives.counts["drivers"],
        cars=drives.counts["cars"],
        cars_driven=drives.counts["cars_driven"],
        households_with_a_car=drives.counts["households_with_a_car"],
        households_with_two_cars=drives.counts["households_with_two_cars"],
        traversals=len(day.routes.edge),
        segments=len(numbering.rows),
        segments_used=numbering.used,
        vehicle_km=round(float(distance.sum()) / 1000, 1),
        distance_m=_spread(distance),
        drive_s=_spread((day.arrival - day.start) / 1000),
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
        fit=[
            RoadFit(group=group, label=label, model=round(have), reference=round(want))  # type: ignore[arg-type]
            for group, label, have, want in drives.fit
        ],
        comparison=RoadComparison(published=published, **comparison),  # type: ignore[arg-type]
        stations=[
            RoadStation(
                number=station.number,
                name=station.name,
                road=station.road,
                edges=numbering.edges(np.array(station.edges)).tolist(),
                counted=round(station.counted),
                modelled=round(station.modelled),
                counted_evening=round(station.counted_evening),
                modelled_evening=round(station.modelled_evening),
            )
            for station in stations
        ],
        jams=RoadJams(
            rounds=len(day.by_round),
            roads=delayed,
            driving_h=round(float((day.arrival - day.start - waited).sum()) / HOUR_MS, 1),
            waiting_h=round(float(waited.sum()) / HOUR_MS, 1),
            drives_waiting=round(float((waited >= _NOTICED_MS).mean()), 4),
            median_s=round(float(np.median(waited)) / 1000, 1),
            p95_s=round(float(np.percentile(waited, 95)) / 1000, 1),
            late_free=round(float((day.free_arrival > late).mean()), 4),
            late=round(float((day.arrival > late).mean()), 4),
            by_round=day.by_round,
        ),
        course=_course(day.start, day.arrival),
        course_free=_course(day.start, day.free_arrival),
        network_path=export.NETWORK,
        delays_path=export.DELAYS,
        hours=[
            RoadHour(hour=hour, drives=count, cars=name, use=used[hour])
            for name, hour, count in hours
        ],
        people=RoadPeople(path=PEOPLE, offsets=offsets, first_person=first_person),
        checkpoints=[
            RoadCheckpoint(
                minute=minute,
                driving=int(((day.start <= now) & (now < day.arrival)).sum()),
                waiting=waiting_at(network, day.routes, day.start, day.arrival, day.delays, now),
                driving_free=int(((day.start <= now) & (now < day.free_arrival)).sum()),
            )
            for minute in CHECKPOINTS
            for now in [minute * MINUTE_MS]
        ],
        artifacts=[
            Artifact(
                path=path.name,
                format="pmtiles" if path.suffix == ".pmtiles" else "columns",
                size_bytes=path.stat().st_size,
                sha256=sources.sha256(path),
            )
            for path in sorted(target.iterdir())
        ],
    )


# --- the day --------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Day:
    routes: Routes
    delays: Delays
    planned: Any
    start: Any
    arrival: Any
    waited: Any
    # The same starts and routes without any queue.
    free_arrival: Any
    by_round: list[float]
    links: traffic.Chain


def _settle(
    network: graph.RoadNetwork,
    trips: drivers.Trips,
    choose: Callable[[Any], drivers.Drives],
    zones: int,
    keys: Any,
    assumptions: Assumptions,
    report: Report,
) -> tuple[drivers.Drives, Day]:
    """Let people get used to the jams.

    At each stage they decide whether to take the car, knowing how much time drives lose in which
    commune. Then the day is repeated, and drivers in a jam look for a way around it.
    """
    marks = search.landmarks(network)
    limits = traffic.capacity(network, assumptions)
    expected = Delays.none(len(limits))
    loss = np.zeros(zones)
    by_round: list[float] = []
    routes = Routes(*(np.zeros(size, np.int64) for size in (1, 0, 0, 0, 0)))
    routed = np.empty(0, np.int64)
    for _ in range(assumptions.stages):
        drives = choose(loss)
        row = drives.row
        person, number = trips.person[row], trips.number[row]
        who = keys[person]
        # Plans are whole minutes. Without seconds, thousands of cars would leave at once.
        second = (uniform(SEED, "roads/second", who, number) * 60).astype(np.int64)
        planned = (trips.departure[row].astype(np.int64) * 60 + second) * 1000
        origin, target = trips.origin[row], trips.target[row]
        # Whoever drove before keeps the way.
        known = np.searchsorted(routed, row)
        old = routed[np.minimum(known, max(len(routed) - 1, 0))] == row if len(routed) else None
        fresh = np.arange(len(row)) if old is None else np.flatnonzero(~old)
        found = search.search(
            network, origin[fresh], target[fresh], marks, planned[fresh], expected
        )
        routes = found if old is None else _combined(routes, known, old, fresh, found)
        routed = row
        links = traffic.chain(drives.household, drives.car, person, planned)
        moved = np.zeros(len(row), np.bool_)
        for day in range(assumptions.days_per_stage):
            result = traffic.simulate(network, routes, links, planned, limits, expected)
            start, arrival, waited = traffic.times(network, routes, links, planned, result.delays)
            by_round.append(round(float(waited.sum()) / HOUR_MS, 1))
            print(f"day {len(by_round)}: {len(row)} drives wait {by_round[-1]:.0f} h", flush=True)
            first = not by_round[1:]
            expected = traffic.between(result.delays if first else expected, result.delays)
            if day == assumptions.days_per_stage - 1:
                break
            share = assumptions.rerouted_share / (day + 1)
            draw = uniform(SEED, f"roads/round/{len(by_round)}", who, number)
            # Those who changed before also look again, in case the usual way is better after all.
            again = np.flatnonzero(
                ((draw < share) & (waited > _ANNOYING_MS)) | ((draw < share / 3) & moved)
            )
            moved[again] = True
            better = search.search(
                network, origin[again], target[again], marks, start[again], expected
            )
            routes = routes.replaced(again, better)
        loss = drivers.losses(trips, row, waited, loss, assumptions.longest_known_loss_min)
    lost = float((~routes.found).mean())
    report.check("drives have a permitted route", lost <= LOST_SHARE, f"{lost:.3%} without one")
    free = traffic.arrivals(network, routes, start)
    return drives, Day(
        routes, result.delays, planned, start, arrival, waited, free, by_round, links
    )


def _combined(routes: Routes, known: Any, old: Any, fresh: Any, found: Routes) -> Routes:
    """Routes in a new order of drives, kept where there is one, and new for the others."""
    # Every row takes some old route first. Those without one of their own are then replaced.
    return routes.take(np.where(old, known, 0)).replaced(fresh, found)


@numba.njit(cache=True, parallel=True)
def _waiting(  # type: ignore[no-untyped-def]
    now, start, arrival, first, edge, lost, begin, end, whole, wait_row, wait_bins, bin_ms
):  # fmt: skip
    total = 0
    for drive in numba.prange(len(start)):
        if not start[drive] <= now < arrival[drive]:
            continue
        time = start[drive]
        for row in range(first[drive], first[drive + 1]):
            time += traffic._moving(whole, first, begin, end, drive, row, edge[row])
            if time > now or row + 1 == first[drive + 1]:
                break
            wait = delay_at(wait_row, wait_bins, bin_ms, edge[row], time)
            if now < time + wait:
                total += 1
                break
            time += wait + lost[row]
            if time > now:
                break
    return total


def waiting_at(
    network: graph.RoadNetwork, routes: Routes, start: Any, arrival: Any, delays: Delays, now: int
) -> int:
    """Cars that stand in a queue, counted from the plain lists."""
    return int(
        _waiting(
            now, start, arrival, routes.first, routes.edge, routes.lost, routes.begin,
            routes.end, network.segments.milliseconds.reshape(-1), delays.row, delays.bins,
            delays.bin_ms,
        )
    )  # fmt: skip


def _check(
    network: graph.RoadNetwork,
    trips: drivers.Trips,
    drives: drivers.Drives,
    day: Day,
    region: Region,
    report: Report,
) -> None:
    """Look at the finished day again, without the code that made it."""
    report.check("somebody drives", len(drives.row) > 0, f"{len(drives.row)} drives")
    # A single commune cannot meet figures that hold for the whole country.
    if region.everywhere:
        for group, label, have, want in drives.fit:
            if want >= FIT_LEAST:
                report.check(
                    f"drives by {group} {label} match the survey",
                    abs(have / want - 1) <= FIT_TOLERANCE,
                    f"{have:.0f} against {want:.0f}",
                )
    routes, edge = day.routes, day.routes.edge
    inner = np.ones(len(edge), np.bool_)
    inner[routes.first[1:] - 1] = False
    here = np.flatnonzero(inner)
    gaps = int((network.head[edge[here]] != network.tail[edge[here + 1]]).sum())
    against = int((~network.segments.allowed.reshape(-1)[edge]).sum())
    report.check(
        "routes have no gap and follow every one-way street",
        gaps == 0 and against == 0,
        f"{gaps} gaps, {against} against the direction",
    )
    ends = np.column_stack([edge[routes.first[:-1]] >> 1, edge[routes.first[1:] - 1] >> 1])
    wanted = np.column_stack([trips.origin.segment[drives.row], trips.target.segment[drives.row]])
    report.check("routes join the ends of their trips", bool((ends == wanted).all()), "")

    household, car = drives.household.astype(np.int64), drives.car.astype(np.int64)
    for name, owner in (
        ("no car", household * 8 + car),
        ("nobody", trips.person[drives.row].astype(np.int64)),
    ):
        order = np.lexsort((day.start, owner))
        same = owner[order][1:] == owner[order][:-1]
        overlap = int(((day.start[order][1:] < day.arrival[order][:-1]) & same).sum())
        report.check(f"{name} drives twice at once", overlap == 0, f"{overlap} overlaps")
        if name == "no car":
            begin, end = ends[order][1:, 0], ends[order][:-1, 1]
            jumps = int(((begin != end) & same).sum())
            report.check("cars start where they were left", jumps == 0, f"{jumps} jumps")
    report.check(
        "no household drives more cars than it has",
        bool((car < drives.cars_of_household[household]).all()),
        "",
    )
    early = int((day.start < day.planned).sum())
    report.check("nobody leaves before the plan", early == 0, f"{early} early")


def _course(start: Any, arrival: Any) -> list[int]:
    """Cars on the road at the beginning of every minute."""
    begin = np.minimum(-(-start // MINUTE_MS), 1440)
    end = np.minimum(-(-arrival // MINUTE_MS), 1440)
    change = np.bincount(begin, minlength=1441) - np.bincount(end, minlength=1441)
    result: list[int] = np.cumsum(change)[:1440].tolist()
    return result


# --- inputs ---------------------------------------------------------------------------------------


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


def _buildings(source: Path, area: Any, work: Path) -> Any:
    """Centres of the buildings. Reading the outlines of 3.6 million takes four minutes."""
    reader = sources.sha256(Path(tlm3d.__file__))
    text = f"{source.stat().st_size}/{sources.sha256(source)}/{reader}/{area.bounds}"
    stored = work / "buildings" / f"{hashlib.sha256(text.encode()).hexdigest()[:16]}.npy"
    if not stored.exists():
        stored.parent.mkdir(parents=True, exist_ok=True)
        np.save(stored, shapely.get_coordinates(tlm3d.buildings(source, area)))
    return shapely.points(np.load(stored))


def _spread(values: Any) -> tuple[int, int, int]:
    low, middle, high = np.percentile(values, [5, 50, 95]).round().astype(int).tolist()
    return low, middle, high


def _shown(value: Any) -> str:
    if isinstance(value, dict):
        return ", ".join(f"{name.replace('_', ' ')}: {share:g}" for name, share in value.items())
    return f"{value:g}"


def _build_id(day: Day, population: str) -> str:
    """Files of two builds must never fit together by accident, whatever made them differ."""
    digest = hashlib.sha256(f"{population}/{config.SCENARIO_VERSION}".encode())
    for part in (day.start, day.arrival, day.routes.first, day.routes.edge, day.delays.bins):
        digest.update(np.ascontiguousarray(part).tobytes())
    return digest.hexdigest()[:8]
