"""The fictional population: its building blocks, the offline extract and the published files."""

import datetime as dt
import json
from dataclasses import replace
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import pandas as pd
import pytest
import shapely
from test_transit import read

from atlas_geo import paths, snapshots, sources
from atlas_geo.adapters import statistics
from atlas_geo.adapters.statistics import AGE_BANDS
from atlas_geo.contracts import Catalog, PopulationManifest
from atlas_geo.population import activities, build, config, destinations, households, targets, zones
from atlas_geo.population.activities import DAY, Clockwork, Rhythm
from atlas_geo.population.config import Assumptions
from atlas_geo.population.draws import rounded, stratified, uniform
from atlas_geo.population.zones import CANTONS, Zones
from atlas_geo.report import Report

Built = tuple[Path, Catalog]
CHILD, YOUTH, PARENT, OLD = 0, 1, 3, 7


# --- random numbers ---------------------------------------------------------------------------


def test_a_draw_depends_on_its_own_key_only() -> None:
    keys = np.arange(1000)
    draws = uniform(1, "step", keys)
    assert (uniform(1, "step", keys[::-1])[::-1] == draws).all()
    assert uniform(1, "step", keys[500:501])[0] == draws[500]
    assert not np.isclose(uniform(2, "step", keys), draws).any()
    assert not np.isclose(uniform(1, "other", keys), draws).any()
    assert draws.min() >= 0 and draws.max() < 1
    assert draws.mean() == pytest.approx(0.5, abs=0.03)


def test_rounding_keeps_the_sum_and_favours_nobody() -> None:
    expected = np.array([0.2, 3.7, 0.0, 1.1])
    results = [rounded(expected, float(draw)) for draw in uniform(1, "r", np.arange(4000))]
    assert {int(result.sum()) for result in results} == {5}
    assert all((np.abs(result - expected) < 1).all() for result in results)
    assert np.mean(results, axis=0) == pytest.approx(expected, abs=0.03)


def test_stratified_draws_cut_groups_at_the_right_weight() -> None:
    group = np.repeat([5, 9], [300, 100])
    weight = np.tile([1, 3], 200)
    position = stratified(uniform(1, "s", np.arange(400)), group, weight)
    for number in (5, 9):
        members = group == number
        chosen = members & (position < 0.3)
        assert weight[chosen].sum() / weight[members].sum() == pytest.approx(0.3, abs=0.02)


# --- households -------------------------------------------------------------------------------


def ages(**counts: int) -> Any:
    result = np.zeros(len(AGE_BANDS), dtype=int)
    for name, count in counts.items():
        result[{"child": CHILD, "youth": YOUTH, "parent": PARENT, "old": OLD}[name]] = count
    return result


@pytest.mark.parametrize(
    ("people", "sizes"),
    [
        (ages(child=4, parent=4), [4, 4]),
        (ages(child=1, youth=2, parent=3), [2, 2, 2]),
        (ages(youth=6), [3, 3]),
        (ages(old=3), [1, 1, 1]),
        (ages(child=5, youth=1, parent=1, old=6), [7, 6]),
    ],
)
def test_homes_have_the_right_size_and_a_grown_up(people: Any, sizes: list[int]) -> None:
    homes, replaced = households.assemble(people, sizes)
    assert [len(home) for home in homes] == sizes
    assert replaced == 0
    everybody = [age for home in homes for age in home]
    assert (np.bincount(everybody, minlength=len(AGE_BANDS)) == people).all()
    assert all(max(home) > CHILD for home in homes)


def test_children_live_with_people_of_parents_age() -> None:
    homes, _ = households.assemble(ages(child=2, parent=2, old=2), [2, 2, 2])
    assert sorted(map(sorted, homes)) == [[CHILD, PARENT], [CHILD, PARENT], [OLD, OLD]]


def test_a_home_without_any_grown_up_gets_one_and_it_is_counted() -> None:
    homes, replaced = households.assemble(ages(child=3, parent=1), [2, 2])
    assert replaced == 1
    assert all(max(home) == PARENT for home in homes)


# --- targets ----------------------------------------------------------------------------------


def make_zones(bfs: list[int], canton: list[int]) -> Zones:
    count = len(bfs)
    place = np.arange(count) * 10.0
    return Zones(
        bfs=np.array(bfs),
        canton=np.array(canton),
        canton_code=["AR"] * count,
        residents=np.full(count, 1000),
        centre=np.column_stack([place, place]),
        distance=np.abs(place[:, None] - place[None, :]) + 1,
    )


@pytest.fixture
def matrix(tmp_path: Path) -> dict[str, Path]:
    changes = tmp_path / "changes.csv"
    changes.write_text("from,from_name,to,to_name\n1,Old,7,New\n2,Other,7,New\n")
    flows = tmp_path / "matrix.csv"
    header = "PERSPECTIVE,REF_YEAR,GEO_CANT_RESID,GEO_COMM_RESID,GEO_CANT_WORK,GEO_COMM_WORK,VALUE"
    rows = [
        "R,2020,15,1,15,1,10",
        "R,2020,15,2,15,1,20",  # both former communes are one now
        "R,2020,15,1,15,8,30",
        "R,2020,15,1,15,7777,4",  # a commune of canton 15 that is not named
        "R,2020,15,1,77,7777,3",  # not even the canton is named
        "R,2020,15,1,17,99,2",  # outside this build
        "R,2020,15,8,15,8,5",
        "R,2018,15,8,15,8,1000",
        "W,2020,15,8,15,8,1000",
        "R,2020,17,99,15,8,1000",
    ]
    flows.write_text("\n".join([header, *rows]) + "\n", encoding="utf-8-sig")
    return {config.CHANGES: changes, config.MATRIX: flows}


def test_commuters_move_to_todays_communes_and_hidden_ones_stay_hidden(
    matrix: dict[str, Path],
) -> None:
    here = make_zones([7, 8], [15, 15])
    flows = targets.work_flows(matrix, here, Report())
    found = dict(zip(zip(flows.home, flows.work, strict=True), flows.employees, strict=True))
    assert found == {
        (0, 0): 30,
        (0, 1): 30,
        (0, int(here.unnamed(15))): 4,
        (0, here.outside): 5,
        (1, 1): 5,
    }


def test_a_split_commune_is_refused(tmp_path: Path) -> None:
    path = tmp_path / "changes.csv"
    path.write_text("from,from_name,to,to_name\n1,Old,7,New\n1,Old,8,Other\n")
    with pytest.raises(ValueError, match="split"):
        statistics.commune_changes(path)


def test_a_commune_without_commuters_stops_the_build(matrix: dict[str, Path]) -> None:
    report = Report()
    targets.work_flows(matrix, make_zones([7, 8, 9], [15] * 3), report)
    assert [check["passed"] for check in report.checks] == [False]


def test_suppressed_cells_are_neither_zero_nor_worked_out() -> None:
    table = statistics.households(
        paths.SNAPSHOTS / "bfs-households-2024.csv",
        paths.SNAPSHOTS / "bfs-persons-in-households-2024.csv",
    )
    hidden = np.isnan(table.households)
    assert hidden.sum() == 440
    # The published total of such a row would give the hidden number away. The table keeps the gap.
    assert np.isnan(table.households[hidden]).all()
    assert snapshots._cell({"OBS_STATUS": "Q", "OBS_VALUE": ""}) == snapshots.SUPPRESSED
    with pytest.raises(sources.SourceError, match="unknown observation status"):
        snapshots._cell({"OBS_STATUS": "Z", "OBS_VALUE": "4"})


# --- destinations and days --------------------------------------------------------------------


def test_commuters_follow_the_published_shares() -> None:
    flows = targets.WorkFlows(
        home=np.array([0, 0, 1]), work=np.array([0, 5, 1]), employees=np.array([75, 25, 9])
    )
    position = (np.arange(100) + 0.5) / 100
    chosen = destinations._follow(flows, 2, np.zeros(100, dtype=int), position)
    assert np.bincount(chosen, minlength=6).tolist() == [75, 0, 0, 0, 0, 25]
    assert (destinations._follow(flows, 2, np.ones(3, dtype=int), position[:3]) == 1).all()


def test_zone_distances_run_between_built_up_areas() -> None:
    communes = gpd.GeoDataFrame(
        {"bfs": [1, 2], "canton": [1, 1], "population": [5, 5]},
        geometry=[shapely.box(0, 0, 10_000, 10_000), shapely.box(10_000, 0, 20_000, 10_000)],
        crs="EPSG:2056",
    )
    villages = gpd.GeoDataFrame(
        geometry=[shapely.box(8_000, 4_000, 12_000, 6_000)], crs="EPSG:2056"
    )
    result = zones.build(communes, {1: "ZH"}, villages, Assumptions(detour=1.0), Report())
    assert result.centre.tolist() == [[9_000, 5_000], [11_000, 5_000]]
    assert result.distance[0, 1] == pytest.approx(2)
    # Two places in the same village are closer to each other than to the next one, but not at zero.
    assert 0 < result.distance[0, 0] < 2


def test_times_follow_the_hours_of_the_survey() -> None:
    clock = Clockwork([0] * 7 + [3, 1] + [0] * 15)
    times = [clock.time(draw, 0, DAY) for draw in np.linspace(0.001, 0.999, 1000)]
    assert min(times) >= 7 * 60 and max(times) <= 9 * 60
    assert np.mean([time < 8 * 60 for time in times]) == pytest.approx(0.75, abs=0.01)
    assert 8 * 60 <= clock.time(0.5, 8 * 60, 9 * 60) <= 9 * 60


@pytest.mark.parametrize("role", [config.COMMUTER, config.WORKING_STUDENT, config.STUDENT])
@pytest.mark.parametrize("extreme", [0.0, 0.5, 1 - 2**-53])
@pytest.mark.parametrize("km", [0.1, 40.0, 350.0])
def test_a_day_stays_in_order_however_the_dice_fall(role: int, extreme: float, km: float) -> None:
    flat = Clockwork([1.0] * 24)
    places = destinations.Places(
        work=None,
        education=None,
        errand=np.array([[0.5, 1.0]]),
        leisure=np.array([[0.5, 1.0]]),
        distance=np.array([[0.5, km]]),
        decay={},
    )
    rhythm = Rhythm(
        work_attendance=1,
        evening_leisure=0.5,
        outings_twice=1,
        outing_leisure=0.5,
        fixed_minutes={config.WORK: 9, config.ERRAND: 10, config.LEISURE: 24},
        school_minutes=(11, 19, 12),
        clocks=dict.fromkeys((config.WORK, config.EDUCATION, config.ERRAND, config.LEISURE), flat),
    )
    cases = [{name: extreme} for name in activities._DRAWS]
    cases.append({"kind": 0.0, "pace": 0.99, "out": 0.99})
    for case in cases:
        draw = dict.fromkeys(activities._DRAWS, 0.4) | {"attends": 0.0} | case
        planner = activities._Planner(0, draw, places, rhythm, Assumptions())
        planner.duty(role, 1, 1, 1)
        planner.free_time(1.0)
        free = activities._Planner(0, draw, places, rhythm, Assumptions())
        free.free_time(1.0)
        for trips in (planner.trips, free.trips):
            assert trips, "somebody who goes out makes trips"
            clock = 0
            for trip in trips:
                assert trip.departure >= clock and trip.minutes >= 1
                clock = trip.arrival
            assert clock < DAY
            assert trips[-1].activity == config.HOME and trips[-1].zone == 0


def test_model_days_leave_out_holidays() -> None:
    days = build.holidays()
    assert "2027-03-26" in days and "2027-03-29" in days  # Good Friday, Easter Monday
    assert "2027-05-06" in days  # Ascension
    assert "2027-08-01" not in days  # a Sunday, which the model leaves out anyway
    assert all(dt.date.fromisoformat(day).weekday() < 5 for day in days)


# --- the offline extract ----------------------------------------------------------------------


def manifest_of(folder: Path) -> PopulationManifest:
    return PopulationManifest.model_validate_json((folder / "population.json").read_text("utf-8"))


def check_records(folder: Path) -> tuple[PopulationManifest, dict[str, Any]]:
    """Everything a reader relies on, for the extract and for the published files."""
    manifest = manifest_of(folder)
    header, table = read(folder / manifest.path)
    assert header["buildId"] == manifest.build_id
    # What is stored about a person. No name, no exact age, no address, no sex, no income.
    assert {name for name in table if name.startswith(("person", "household"))} == {
        "householdSize",
        "householdWeight",
        "householdPerson",
        "personAge",
        "personRole",
        "personWork",
        "personEducation",
        "personTrips",
    }
    assert table["zoneRecords"].sum() == len(table["householdSize"]) == manifest.household_records
    assert table["householdSize"].sum() == len(table["personAge"]) == manifest.resident_records
    assert table["personTrips"].sum() == len(table["tripZone"]) == manifest.trip_records
    assert (table["householdWeight"] > 0).all()
    # Where the household begins among all residents of the model.
    assert (np.diff(table["householdPerson"]) >= table["householdSize"][:-1]).all()
    assert table["householdPerson"][-1] + table["householdSize"][-1] <= manifest.modelled_residents
    assert manifest.household_records < manifest.modelled_households

    person = np.repeat(np.arange(len(table["householdSize"])), table["householdSize"])
    weight = table["householdWeight"][person].astype(np.int64)
    zone = np.repeat(np.arange(len(table["zoneNumber"])), table["zoneRecords"])[person]
    residents = np.bincount(zone, weight, len(table["zoneNumber"])) / 1000
    # Whole households without fractional scaling can differ by a few people where cells are hidden.
    assert residents == pytest.approx(table["zoneResidents"], abs=15)
    assert residents.sum() == pytest.approx(table["zoneResidents"].sum(), rel=1e-3)
    assert round(weight.sum() / 1000) == manifest.weighted_residents
    assert round(np.dot(weight, table["personTrips"]) / 1000) == manifest.weighted_trips
    works = np.isin(table["personRole"], (config.COMMUTER, config.WORKING_STUDENT))
    assert np.array_equal(table["personWork"] >= 0, works)
    studies = np.isin(table["personRole"], (config.STUDENT, config.WORKING_STUDENT, config.PUPIL))
    assert np.array_equal(table["personEducation"] >= 0, studies)
    for point in manifest.checkpoints:
        assert point.travelling + sum(point.by_activity) == weight.sum()
    assert manifest.checkpoints[0].by_activity[config.HOME] == weight.sum()
    return manifest, table


def test_extract_keeps_every_promise_of_the_file(built: Built) -> None:
    manifest, table = check_records(built[0])
    assert manifest.profile == "fixture"
    assert set(table["zoneNumber"]) >= {3001, 3101}
    # Most people in this corner work in the canton of St. Gallen, which is not part of it.
    outside = len(table["zoneNumber"]) + CANTONS
    assert (table["tripZone"] == outside).any()
    assert manifest.official_residents > manifest.residents_in_private_households


def test_empty_or_incompatible_margins_cannot_make_people_or_places() -> None:
    inputs = {
        source.id: sources.fetch(source)
        for source in sources.load_manifest().values()
        if source.kind == "vendored"
    }
    area = replace(make_zones([3001], [15]), residents=np.array([100_000]))
    wanted = targets.load(inputs, area, Assumptions(), Report())
    with pytest.raises(ValueError, match="resident and household"):
        targets.check_support(replace(wanted, residents=np.zeros(1)))
    with pytest.raises(ValueError, match="no service jobs"):
        targets.check_support(replace(wanted, service_jobs=np.zeros(1)))
    with pytest.raises(ValueError, match="empty size or age"):
        targets.check_support(replace(wanted, households=np.zeros_like(wanted.households)))
    # A commune composed solely of children cannot fill one-person homes.
    children = np.zeros_like(wanted.persons_by_age)
    children[0, CHILD] = wanted.residents[0]
    _, residual = households.fit_ages(replace(wanted, persons_by_age=children))
    assert residual > 0.001


def test_residents_do_not_depend_on_what_else_is_built(built: Built) -> None:
    """Canton Appenzell Innerrhoden alone gives the same households as both cantons together."""
    inputs = {
        source.id: sources.fetch(source)
        for source in sources.load_manifest().values()
        if source.kind == "vendored"
    }
    _, table = read(built[0] / "population.bin")
    numbers = table["zoneNumber"]
    inner = numbers >= 3101

    def generate(bfs: Any, seed: int) -> households.Population:
        place = replace(
            make_zones(list(bfs), [16 if number >= 3101 else 15 for number in bfs]),
            canton_code=["AI" if number >= 3101 else "AR" for number in bfs],
            residents=np.full(len(bfs), 10**6),
        )
        assumptions = Assumptions()
        wanted = targets.load(inputs, place, assumptions, Report())
        return households.generate(place, wanted, assumptions, seed, Report())

    alone = generate(numbers[inner], config.SEED)
    both = generate(numbers, config.SEED)
    homes, people = inner[both.household_zone], inner[both.zone]
    assert 0 < people.sum() < len(people)
    assert (alone.household_size == both.household_size[homes]).all()
    assert (alone.household_weight == both.household_weight[homes]).all()
    assert (alone.age == both.age[people]).all()
    assert (alone.key == both.key[people]).all()

    other = generate(numbers[inner], config.SEED + 1)
    assert (other.household_size == alone.household_size).all()
    assert (other.age != alone.age).any()


def test_snapshot_finds_everybody_in_exactly_one_state() -> None:
    schedule = activities.Schedule(
        first=np.array([0, 2, 2]),
        departure=np.array([480, 1000]),
        minutes=np.array([20, 20]),
        zone=np.array([4, 0]),
        activity=np.array([config.WORK, config.HOME]),
        purpose=np.array([config.WORK, config.WORK]),
    )
    seen = {
        minute: tuple(part.tolist() for part in activities.snapshot(schedule, minute))
        for minute in (479, 480, 499, 500, 999, 1000, 1020)
    }
    assert seen[479] == ([-1, -1], [False, False])
    assert seen[480] == seen[499] == ([0, -1], [True, False])
    assert seen[500] == seen[999] == ([0, -1], [False, False])
    assert seen[1000] == ([1, -1], [True, False])
    assert seen[1020] == ([1, -1], [False, False])


# --- the published files ----------------------------------------------------------------------


def test_published_population_covers_the_country() -> None:
    manifest, table = check_records(paths.WEB_DATA)
    assert manifest.profile == "switzerland"
    assert table["zoneHouseholds"].sum() == 4_063_044
    measures = {entry.id: entry for entry in manifest.measures}
    assert measures["households_6+"].reference == 58_281
    assert measures["km_errand"].reference == pytest.approx(7.54, abs=0.01)
    assert measures["km_work"].group == "fitted"
    after_errand = table["tripActivity"][:-1] == config.ERRAND
    assert (table["tripPurpose"][1:][after_errand] == config.ERRAND).all()
    assert len(table["zoneNumber"]) == 2110
    assert manifest.weighted_residents == pytest.approx(manifest.modelled_residents, abs=5)
    assert manifest.modelled_residents == pytest.approx(8_861_257, rel=1e-3)
    assert manifest.seed == str(config.SEED)
    catalog = json.loads((paths.WEB_DATA / "catalog.json").read_text("utf-8"))
    known = {dataset["id"] for dataset in catalog["datasets"]}
    assert {*manifest.dataset_ids, *(m.dataset_id for m in manifest.measures)} <= known
    assert {"fitted", "compared"} <= {measure.group for measure in manifest.measures}


def test_every_assumption_is_explained() -> None:
    names = pd.Index(Assumptions.__dataclass_fields__)
    assert set(names) == set(config.NOTES)
