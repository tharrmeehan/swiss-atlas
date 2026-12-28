from pathlib import Path
from typing import Any

import pytest
from transit_feed import load, times, trips

from atlas_geo.transit.gtfs import NO_ALIGHTING, NO_BOARDING, Feed, mode_of

ONE = trips("R,W,t1,Cestadt,101")
ONE_TIMES = times(
    "t1,08:00:00,08:00:00,A,1", "t1,08:05:00,08:07:00,B,2", "t1,08:20:00,08:20:00,C,3"
)


def names(feed: Feed, pattern: int = 0) -> list[str]:
    return [feed.stops["stop_id"][stop] for stop in feed.patterns["stops"][pattern]]


def profile(feed: Feed, trip: int = 0) -> tuple[list[int], list[int]]:
    row = feed.profiles.row(feed.trips["profile_idx"][trip], named=True)
    return list(row["run"]), list(row["dwell"])


def rejected(report: Any) -> dict[str, int]:
    return {key: n for key, n in report.counts["transit"]["trips_rejected"].items() if n}


def test_trip_becomes_pattern_profile_and_start(tmp_path: Path) -> None:
    feed, _ = load(tmp_path, trips=ONE, stop_times=ONE_TIMES)
    trip = feed.trips.row(0, named=True)
    assert (trip["mode"], trip["start"], trip["number"]) == ("rail", 480, 101)
    assert names(feed) == ["A", "B", "C"]
    assert profile(feed) == ([0, 5, 13], [0, 2, 0])
    assert feed.masks[trip["mask_idx"]].tolist() == [*[True] * 5, False, False] * 2


def test_times_after_midnight_are_not_wrapped(tmp_path: Path) -> None:
    late = times("t1,23:50:00,23:50:00,A,1", "t1,24:10:00,24:11:00,B,2", "t1,26:00:00,26:00:00,C,3")
    feed, report = load(tmp_path, trips=ONE, stop_times=late)
    assert feed.trips["start"][0] == 23 * 60 + 50
    assert profile(feed) == ([0, 20, 109], [0, 1, 0])
    assert report.counts["transit"]["latest_service_minute"] == 26 * 60


def test_stops_follow_the_numeric_sequence_not_the_file(tmp_path: Path) -> None:
    mixed = times(
        "t1,08:20:00,08:20:00,A,10", "t1,08:00:00,08:00:00,A,1", "t1,08:05:00,08:05:00,B,2"
    )
    feed, _ = load(tmp_path, trips=ONE, stop_times=mixed)
    assert names(feed) == ["A", "B", "A"], "a loop calls at the same stop twice"


@pytest.mark.parametrize(
    ("rows", "reason"),
    [
        (["t1,08:00:00,08:00:00,A,1"], "single_stop"),
        (["t1,08:00:00,08:00:00,A,1", "t1,07:59:00,08:01:00,B,2"], "time_runs_backwards"),
        (["t1,08:00:00,08:00:00,A,1", "t1,08:05:00,08:04:00,B,2"], "time_runs_backwards"),
        (["t1,08:00:00,08:00:00,A,1", "t1,08:05:00,08:05:00,Z,2"], "unknown_stop"),
        (["t1,08:00:00,08:00:00,A,1", "t1,,,B,2"], "unreadable_time"),
        (["t1,08:00:00,08:00:00,A,1", "t1,08:05:30,08:05:30,B,2"], "time_with_seconds"),
        (["t1,08:00:00,08:00:00,A,1", "t1,08:05:00,08:05:00,B,1"], "repeated_sequence"),
    ],
)
def test_broken_trips_are_left_out_and_counted(
    tmp_path: Path, rows: list[str], reason: str
) -> None:
    good = times("t2,09:00:00,09:00:00,A,1", "t2,09:09:00,09:09:00,B,2", *rows)
    feed, report = load(tmp_path, trips=trips("R,W,t1,,1", "R,W,t2,,2"), stop_times=good)
    assert feed.trips["number"].to_list() == [2]
    assert rejected(report) == {reason: 1}
    assert not report.checks[-1]["passed"], "half of all trips is far too many to lose"


def test_headway_trips_have_no_departures_to_show(tmp_path: Path) -> None:
    feed, report = load(
        tmp_path,
        trips=trips("R,W,t1,,1", "R,W,t2,,2"),
        stop_times=times(
            *(f"{t},08:00:00,08:00:00,A,1\n{t},08:09:00,08:09:00,B,2" for t in ("t1", "t2"))
        ),
        frequencies="trip_id,start_time,end_time,headway_secs,exact_times\n"
        "t1,08:00:00,18:00:00,600,0\n",
    )
    assert feed.trips["number"].to_list() == [2]
    assert report.counts["transit"]["trips_dropped_headway_only"] == {"rail": 1}


def _twice(tmp_path: Path, first: str, second: str) -> Feed:
    """The same journey, listed under two sets of service days."""
    return load(
        tmp_path,
        trips=trips(f"R,{first},t1,Beheim,5", f"R,{second},t2,Beheim,5"),
        stop_times=times(
            *(f"{t},08:00:00,08:00:00,A,1\n{t},08:09:00,08:09:00,B,2" for t in ("t1", "t2"))
        ),
    )[0]


def test_journey_split_over_service_days_is_joined(tmp_path: Path) -> None:
    feed = _twice(tmp_path, "W", "S")
    assert feed.trips.height == 1
    assert feed.masks[feed.trips["mask_idx"][0]].all()


def test_journeys_that_run_side_by_side_stay_apart(tmp_path: Path) -> None:
    feed = _twice(tmp_path, "W", "D")
    assert feed.trips.height == 2
    assert sum(int(feed.masks[mask].sum()) for mask in feed.trips["mask_idx"]) == 10 + 14


def test_trips_entirely_abroad_are_left_out(tmp_path: Path) -> None:
    feed, report = load(
        tmp_path,
        trips=trips("R,W,t1,,1", "R,W,t2,,2"),
        stop_times=times(
            "t1,08:00:00,08:00:00,X,1",
            "t1,08:09:00,08:09:00,Y,2",
            "t2,08:00:00,08:00:00,X,1",
            "t2,08:09:00,08:09:00,A,2",
        ),
    )
    assert feed.trips["number"].to_list() == [2]
    assert report.counts["transit"]["trips_dropped_outside_switzerland"] == 1


def test_missing_route_fails_the_check(tmp_path: Path) -> None:
    _, report = load(
        tmp_path,
        trips=trips("R,W,t1,,1", "NOPE,W,t2,,2"),
        stop_times=times("t1,08:00:00,08:00:00,A,1", "t1,08:09:00,08:09:00,B,2"),
    )
    failed = [check["name"] for check in report.checks if not check["passed"]]
    assert failed == ["timetable trips reference existing routes and services"]


def test_calls_closed_to_passengers_are_marked(tmp_path: Path) -> None:
    feed, report = load(
        tmp_path,
        trips=trips("R,W,t1,,1"),
        stop_times="trip_id,arrival_time,departure_time,stop_id,stop_sequence,"
        "pickup_type,drop_off_type\n"
        "t1,08:00:00,08:00:00,A,1,0,1\n"
        "t1,08:05:00,08:05:00,B,2,1,0\n"
        "t1,08:09:00,08:09:00,A,3,0,1\n"
        "t1,08:20:00,08:20:00,C,4,1,0\n",
    )
    closed = feed.profiles["closed"][feed.trips["profile_idx"][0]].to_list()
    assert closed == [0, NO_BOARDING, NO_ALIGHTING, 0], "the ends of a trip are not special"
    assert report.counts["transit"]["calls_without_boarding"] == 1


def test_two_timezones_are_refused(tmp_path: Path) -> None:
    agencies = "agency_id,agency_name,agency_timezone\n1,A,Europe/Berlin\n2,B,Europe/London\n"
    with pytest.raises(ValueError, match="one timezone"):
        load(tmp_path, agency=agencies, trips=ONE, stop_times=ONE_TIMES)


@pytest.mark.parametrize(
    ("code", "mode"),
    [
        (2, "rail"),
        (0, "tram"),
        (3, "bus"),
        (102, "rail"),
        (401, "tram"),
        (700, "bus"),
        (900, "tram"),
        (1000, "ferry"),
        (1300, "cableway"),
        (1400, "cableway"),
        (1100, None),  # air service: known to the standard, unknown to this atlas
        (99, None),
    ],
)
def test_route_types(code: int, mode: str | None) -> None:
    assert mode_of(code) == mode
