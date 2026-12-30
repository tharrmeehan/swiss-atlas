"""Runs the population part of the build and describes the result in `population.json`."""

import datetime as dt
import hashlib
import json
from collections.abc import Mapping
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np

from atlas_geo.adapters.statistics import AGE_BANDS
from atlas_geo.contracts import (
    PopulationAssumption,
    PopulationCheckpoint,
    PopulationManifest,
    PopulationMeasure,
    PopulationProfile,
    Source,
)
from atlas_geo.population import (
    activities,
    config,
    destinations,
    evaluate,
    export,
    households,
    roles,
    sample,
    targets,
)
from atlas_geo.population import zones as places
from atlas_geo.population.config import Assumptions
from atlas_geo.population.households import WEIGHT_UNIT, Population
from atlas_geo.report import Report

FILE = "population.bin"
DATASETS = [
    config.HOUSEHOLDS,
    config.PERSONS,
    config.CHILDREN,
    config.COMMUTERS,
    config.EMPLOYMENT,
    config.MATRIX,
    config.CHANGES,
    config.JOBS,
    config.HOURLY,
    config.WEEKDAY_TRIPS,
    config.EDUCATION_TRIPS,
    config.MOBILE,
    config.WEEKDAY_HOURS,
    config.COMMUTE_LENGTH,
    "swisstopo.swisstlmregio",
    "bfs.communes",
]
# Years in which the atlas can show a date.
YEARS = (2026, 2027)
CHECKPOINTS = (0, 330, 460, 465, 615, 720, 1050, 1200, 1439)


@dataclass(frozen=True)
class Model:
    """The whole population, or the sample of it that the map uses."""

    zones: places.Zones
    targets: targets.Targets
    population: Population
    role: Any
    places: destinations.Places
    schedule: activities.Schedule
    measures: list[PopulationMeasure]
    profiles: list[PopulationProfile]


def simulate(
    inputs: Mapping[str, Path],
    municipalities: gpd.GeoDataFrame,
    canton_code: dict[int, str],
    settlement: gpd.GeoDataFrame,
    report: Report,
    *,
    national: bool,
    assumptions: Assumptions,
    seed: int = config.SEED,
) -> Model:
    zones = places.build(municipalities, canton_code, settlement, assumptions, report)
    wanted = targets.load(inputs, zones, assumptions, report)
    flows = targets.work_flows(inputs, zones, report)
    report.raise_on_failure()
    people = households.generate(zones, wanted, assumptions, seed, report)
    role = roles.assign(zones, wanted, people, assumptions, seed, report)
    goals = destinations.choose(zones, wanted, flows, people, role, assumptions, seed, report)
    rhythm = activities.tune(zones, wanted, people, role, goals, assumptions, report)
    schedule = activities.plan(wanted, people, role, goals, rhythm, assumptions, seed, report)
    measures, profiles = evaluate.Evaluation(
        zones, wanted, people, role, goals, schedule, flows, national=national
    ).run(report)
    return Model(zones, wanted, people, role, goals, schedule, measures, profiles)


def sampled(model: Model, assumptions: Assumptions) -> tuple[Model, Any]:
    """The sample, and the number of each of its people in the whole model."""
    people, role, goals, schedule, person = sample.draw(
        model.population, model.places, model.role, model.schedule,
        assumptions.households_per_sampled_one, config.SEED,
    )  # fmt: skip
    return (
        replace(model, population=people, role=role, places=goals, schedule=schedule),
        person,
    )


def build(
    inputs: Mapping[str, Path],
    manifest: Mapping[str, Source],
    municipalities: gpd.GeoDataFrame,
    canton_code: dict[int, str],
    settlement: gpd.GeoDataFrame,
    geography: Source,
    population_date: str,
    target: Path,
    report: Report,
    *,
    national: bool,
) -> tuple[PopulationManifest, Model, Model]:
    """Write the sample. Returns its description, the sample and the whole population."""
    assumptions = Assumptions()
    everybody = simulate(
        inputs,
        municipalities,
        canton_code,
        settlement,
        report,
        national=national,
        assumptions=assumptions,
    )
    identity = build_id(manifest, geography, assumptions, national=national)
    model, person = sampled(everybody, assumptions)
    full = everybody.population
    # The weights of the sample have to give the same people as the whole.
    gap = abs(int(model.population.weight.sum()) - int(full.weight.sum())) / WEIGHT_UNIT
    report.check("the sample stands for everybody", gap < 1 + 1e-4 * len(full.age), f"{gap:.1f}")
    report.count(
        "population_sample",
        household_records=len(model.population.household_size),
        resident_records=len(person),
        trips=len(model.schedule.departure),
    )
    export.write(
        model.zones,
        model.targets,
        model.population,
        model.role,
        model.places,
        model.schedule,
        person,
        identity,
        target / FILE,
    )
    people = model.population
    described = PopulationManifest(
        schema_version="1.0",
        path=FILE,
        model_version=config.MODEL_VERSION,
        build_id=identity,
        seed=str(config.SEED),
        classification="synthetic",
        profile="switzerland" if national else "fixture",
        geography_dataset_id=geography.id,
        geography_version=geography.version,
        population_date=population_date,
        excluded_dates=holidays(),
        household_records=len(people.household_size),
        resident_records=len(people.age),
        modelled_households=len(full.household_size),
        modelled_residents=len(full.age),
        modelled_trips=len(everybody.schedule.departure),
        weighted_residents=round(int(people.weight.sum()) / WEIGHT_UNIT),
        weighted_households=round(int(people.household_weight.sum()) / WEIGHT_UNIT),
        residents_in_private_households=int(model.targets.residents.sum()),
        official_residents=int(model.zones.residents.sum()),
        trip_records=len(model.schedule.departure),
        weighted_trips=round(int(people.weight[model.schedule.person].sum()) / WEIGHT_UNIT),
        ages=list(AGE_BANDS),
        roles=list(config.ROLES),
        activities=list(config.ACTIVITIES),
        dataset_ids=DATASETS,
        assumptions=[
            PopulationAssumption(id=name, value=_shown(value), note=config.NOTES[name])
            for name, value in asdict(assumptions).items()
        ],
        rules=list(config.FIXED_RULES),
        measures=model.measures,
        profiles=model.profiles,
        checkpoints=[_checkpoint(model, minute) for minute in CHECKPOINTS],
    )
    return described, model, everybody


def _checkpoint(model: Model, minute: int) -> PopulationCheckpoint:
    latest, moving = activities.snapshot(model.schedule, minute)
    weight = model.population.weight
    activity = np.where(latest >= 0, model.schedule.activity[latest], config.HOME)
    still = np.bincount(activity[~moving], weight[~moving], len(config.ACTIVITIES))
    return PopulationCheckpoint(
        minute=minute,
        travelling=int(weight[moving].sum()),
        by_activity=[int(value) for value in still],
    )


def _shown(value: Any) -> str:
    if isinstance(value, dict):
        return ", ".join(f"{key}: {share:g}" for key, share in value.items())
    return f"{value:g}"


def build_id(
    manifest: Mapping[str, Source],
    geography: Source,
    assumptions: Assumptions,
    *,
    national: bool,
) -> str:
    """Changes with every input, assumption, seed or model version. Record numbers depend on it."""
    parts = {
        "model": config.MODEL_VERSION,
        "seed": config.SEED,
        "national": national,
        "assumptions": asdict(assumptions),
        "sources": [manifest[name].sha256 for name in DATASETS] + [geography.sha256],
    }
    return hashlib.sha256(json.dumps(parts, sort_keys=True).encode()).hexdigest()[:8]


def holidays() -> list[str]:
    """Weekdays on which most cantons do not work. The model does not cover them."""
    days = []
    for year in YEARS:
        easter = _easter(year)
        days += [
            dt.date(year, 1, 1),
            easter - dt.timedelta(days=2),
            easter + dt.timedelta(days=1),
            easter + dt.timedelta(days=39),
            easter + dt.timedelta(days=50),
            dt.date(year, 8, 1),
            dt.date(year, 12, 25),
            dt.date(year, 12, 26),
        ]
    return [day.isoformat() for day in days if day.weekday() < 5]


def _easter(year: int) -> dt.date:
    """The Gregorian rule in the form of Meeus, Jones and Butcher."""
    a, (b, c) = year % 19, divmod(year, 100)
    d, e = divmod(b, 4)
    g = (8 * b + 13) // 25
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    m = (32 + 2 * e + 2 * i - h - k) % 7
    n = (a + 11 * h + 22 * m) // 451
    month, day = divmod(h + m - 7 * n + 114, 31)
    return dt.date(year, month, day + 1)
