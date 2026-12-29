"""Runs the walking part of the build and describes the result in `walks.json`."""

import datetime as dt
from collections.abc import Mapping, Sequence
from dataclasses import asdict
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import shapely

from atlas_geo.adapters import tlm3d
from atlas_geo.contracts import (
    PopulationAssumption,
    Source,
    WalkCheckpoint,
    WalkExclusion,
    WalkManifest,
    WalkNetworkInfo,
    WalkRegion,
)
from atlas_geo.geometry import to_wgs84
from atlas_geo.population.build import CHECKPOINTS, Model
from atlas_geo.population.config import SEED
from atlas_geo.population.households import WEIGHT_UNIT
from atlas_geo.report import Report
from atlas_geo.walking import config, export, graph, journeys, places
from atlas_geo.walking.config import WALKED, Assumptions

STREETS = "swisstopo.swisstlm3d"
SETTLEMENT = "swisstopo.swisstlmregio"
# Share of junctions in built-up places that must belong to the connected network.
CONNECTED_SHARE = 0.97


def build(
    regions: Sequence[int],
    inputs: Mapping[str, Path],
    source: Source,
    day: dt.date,
    municipalities: gpd.GeoDataFrame,
    settlement: gpd.GeoDataFrame,
    model: Model,
    build_id: str,
    target: Path,
    report: Report,
) -> tuple[WalkManifest, Any]:
    """Write one file per region into `target`. Also returns the numbers of all trips on foot."""
    assumptions = Assumptions()
    kinds = sorted(set(tlm3d.STREET_KINDS.values()))
    names = municipalities.set_index("bfs")
    described = [
        _region(
            int(number),
            names.loc[number],
            inputs[STREETS],
            source.version,
            day,
            settlement,
            model,
            build_id,
            kinds,
            assumptions,
            target,
            report,
        )
        for number in regions
    ]
    manifest = WalkManifest(
        schema_version="1.0",
        population_build_id=build_id,
        network_dataset_id=source.id,
        network_version=source.version,
        profile_version=config.PROFILE_VERSION,
        seed=str(SEED),
        classification="synthetic",
        statuses=list(config.STATUSES),
        kinds=kinds,
        dataset_ids=[STREETS, SETTLEMENT],
        assumptions=[
            PopulationAssumption(id=name, value=f"{value:g}", note=config.NOTES[name])
            for name, value in asdict(assumptions).items()
        ],
        rules=list(config.RULES),
        regions=[region for region, _ in described],
    )
    return manifest, np.concatenate([walked for _, walked in described])


def _region(
    number: int,
    commune: Any,
    path: Path,
    version: str,
    day: dt.date,
    settlement: gpd.GeoDataFrame,
    model: Model,
    build_id: str,
    kinds: list[str],
    assumptions: Assumptions,
    target: Path,
    report: Report,
) -> tuple[WalkRegion, Any]:
    area = commune.geometry
    around = shapely.buffer(area, assumptions.buffer_m)
    streets = tlm3d.streets(path, day, bbox=around.bounds, heights=True)
    streets = streets[shapely.intersects(around, streets.geometry.values)].reset_index(drop=True)
    walk = graph.build(streets, assumptions)
    found = places.find(
        walk,
        area,
        settlement.geometry.values,
        tlm3d.closed_areas(path, area),
        tlm3d.buildings(path, area),
        tlm3d.school_areas(path, area),
        assumptions,
    )
    zone = int(np.flatnonzero(model.zones.bfs == number)[0])
    people, schedule = model.population, model.schedule
    plan = journeys.plan(zone, people, model.role, schedule, found, walk, assumptions, SEED)
    against = graph.directions(walk, plan.ways)

    counts, usable = walk.counts, found.counts
    settled = usable["usable"] / max(usable["built_up"], 1)
    by_status = np.bincount(plan.status, minlength=len(config.STATUSES))
    report.count(
        f"walk_{number}",
        **counts,
        **usable,
        **dict(zip(config.STATUSES, by_status, strict=True)),
        ways=len(plan.ways.start),
    )
    report.check(
        f"walking network of {commune['name']} is connected where people live",
        settled >= CONNECTED_SHARE,
        f"{settled:.2%} of {usable['built_up']} junctions, {CONNECTED_SHARE:.0%} needed",
    )
    report.check(
        f"streets of {commune['name']} meet at one height",
        counts["largest_height_gap_m"] <= graph.HEIGHT_TOLERANCE_M,
        f"largest gap {counts['largest_height_gap_m']} m",
    )
    # Counted once more without the walking code.
    inside = (schedule.zone == zone) & (_departure_zone(model) == zone)
    report.check(
        f"every local trip of {commune['name']} has one outcome",
        int(by_status.sum()) == int(inside.sum()),
        f"{by_status.sum()} of {inside.sum()} trips",
    )

    walked = plan.status == WALKED
    report.check(
        f"somebody walks in {commune['name']}", bool(walked.any()), f"{walked.sum()} walks"
    )
    # Without a walk there is nothing to describe or to write.
    report.raise_on_failure()
    trips = plan.trip[walked]
    person = schedule.person[trips]
    departure = schedule.departure[trips]
    arrival = departure + schedule.minutes[trips]
    name = f"walks-{number}.bin"
    lines = export.write(
        plan,
        walk,
        against,
        kinds,
        {"populationBuildId": build_id, "networkVersion": version, "commune": number},
        target / name,
    )
    distance = plan.ways.distance[plan.way[walked]]
    ends = np.r_[plan.ways.start[plan.way[walked]], plan.ways.end[plan.way[walked]]]
    middle = np.median(shapely.get_coordinates(walk.network.nodes[ends]), axis=0)
    centre = to_wgs84(gpd.GeoDataFrame(geometry=[shapely.Point(middle)], crs=settlement.crs))
    west, south, east, north = to_wgs84(
        gpd.GeoDataFrame(geometry=[area], crs=settlement.crs)
    ).total_bounds
    region = WalkRegion(
        number=number,
        path=name,
        bbox=(round(west, 5), round(south, 5), round(east, 5), round(north, 5)),
        center=(round(centre.geometry.x[0], 5), round(centre.geometry.y[0], 5)),
        resident_records=int((people.zone == zone).sum()),
        walking_records=len(np.unique(person)),
        local_trips=len(plan.trip),
        by_status=by_status.tolist(),
        weighted_walks=round(int(people.weight[person].sum()) / WEIGHT_UNIT),
        ways=len(plan.ways.start),
        lines_used=lines,
        distance_m=tuple(np.percentile(distance, [5, 50, 95]).round().astype(int).tolist()),
        junctions_usable=usable["usable"],
        network=WalkNetworkInfo(
            lines=counts["lines"],
            nodes=counts["nodes"],
            length_km=counts["length_km"],
            parts=counts["parts"],
            connected_share=counts["connected_share"],
            connected_share_settled=round(settled, 4),
            excluded=[
                WalkExclusion(reason=reason, length_km=length)
                for reason, length in counts["excluded_km"].items()
            ],
        ),
        checkpoints=[
            WalkCheckpoint(
                minute=minute, walking=int(((departure <= minute) & (minute < arrival)).sum())
            )
            for minute in CHECKPOINTS
        ],
    )
    return region, trips


def _departure_zone(model: Model) -> Any:
    """Zone in which each trip starts."""
    schedule = model.schedule
    first = np.r_[True, np.diff(schedule.person) != 0]
    return np.where(first, model.population.zone[schedule.person], schedule.origin)
