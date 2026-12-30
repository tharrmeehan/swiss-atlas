"""How much the results move with the seed and with the assumptions nobody has measured."""

import json
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np

from atlas_geo.population import activities, config
from atlas_geo.population.build import Model, simulate
from atlas_geo.population.config import Assumptions
from atlas_geo.population.households import WEIGHT_UNIT
from atlas_geo.report import Report

MIDDAY = 11 * 60
EVENING = 20 * 60
CITY = 261

# Differences between the variants do not need every single household.
BASE = {"households_per_record": 50}
VARIANTS: dict[str, dict[str, Any]] = {
    "reference": {},
    "every household": {"assumptions": {"households_per_record": 1}},
    "seed 1": {"seed": 1},
    "seed 2": {"seed": 2},
    "seed 3": {"seed": 3},
    "half the records": {"assumptions": {"households_per_record": 100}},
    "quarter the records": {"assumptions": {"households_per_record": 200}},
    "detour 1.2": {"assumptions": {"detour": 1.2}},
    "detour 1.4": {"assumptions": {"detour": 1.4}},
    "1 minute per km": {"assumptions": {"minutes_per_km": 1.0}},
    "1.4 minutes per km": {"assumptions": {"minutes_per_km": 1.4}},
    "fewer evenings out": {"assumptions": {"evening_out": 0.30}},
    "more evenings out": {"assumptions": {"evening_out": 0.50}},
    "no lunch at home": {"assumptions": {"lunch_at_home": 0.0}},
}


def run(
    inputs: Mapping[str, Path],
    municipalities: gpd.GeoDataFrame,
    canton_code: dict[int, str],
    settlement: gpd.GeoDataFrame,
    target: Path,
) -> dict[str, dict[str, float]]:
    results = {}
    for name, change in VARIANTS.items():
        # Checks may fail for a variant: that is a finding, not a reason to stop.
        model = simulate(
            inputs,
            municipalities,
            canton_code,
            settlement,
            Report(),
            national=True,
            assumptions=Assumptions().but(**BASE | change.get("assumptions", {})),
            seed=change.get("seed", config.SEED),
        )
        results[name] = summary(model)
        print(f"{name:<22}", results[name])
    target.write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8")
    return results


def summary(model: Model) -> dict[str, float]:
    measures = {measure.id: measure.model for measure in model.measures}
    profile = next(p for p in model.profiles if p.id == "weekday")
    gaps = np.abs(np.array(profile.model) - np.array(profile.reference))
    zones, people, schedule = model.zones, model.population, model.schedule
    city = int(np.flatnonzero(zones.bfs == CITY)[0])

    def present(minute: int) -> float:
        latest, moving = activities.snapshot(schedule, minute)
        zone = np.where(latest >= 0, schedule.zone[latest], people.zone)
        here = (zone == city) & ~moving
        return round(float(people.weight[here].sum()) / WEIGHT_UNIT)

    return {
        "household_records": len(people.household_size),
        "resident_records": len(people.age),
        "trip_records": len(schedule.departure),
        "work_distribution_gap_percent": measures["work_gap"],
        "average_way_to_work_km": measures["commute_km"],
        "work_in_own_canton_percent": measures["work_same_canton"],
        "leave_home_percent": measures["mobile"],
        "average_hourly_gap_points": round(float(gaps.mean()), 2),
        "in_zurich_at_11": present(MIDDAY),
        "in_zurich_at_20": present(EVENING),
    }
