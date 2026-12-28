import datetime as dt

import polars as pl
import pytest

from atlas_geo.transit.calendar import activation, service_day_origin

FIRST, LAST = dt.date(2027, 1, 4), dt.date(2027, 1, 17)  # Monday to Sunday
WEEKDAYS_ONLY = pl.DataFrame(
    {
        "service_id": ["W"],
        **{day: ["1"] for day in ["monday", "tuesday", "wednesday", "thursday", "friday"]},
        "saturday": ["0"],
        "sunday": ["0"],
        "start_date": ["20270105"],
        "end_date": ["20270115"],
    }
)


def exceptions(*rows: tuple[str, str, str]) -> pl.DataFrame:
    return pl.DataFrame(rows, schema=["service_id", "date", "exception_type"], orient="row").cast(
        pl.String
    )


def days(active: object, service: int = 0) -> list[int]:
    return [index + 4 for index, on in enumerate(active[service]) if on]  # type: ignore[index]


def test_weekly_pattern_respects_start_and_end() -> None:
    _, active = activation(WEEKDAYS_ONLY, exceptions(), FIRST, LAST)
    assert days(active) == [5, 6, 7, 8, 11, 12, 13, 14, 15]


def test_exceptions_add_and_remove_days() -> None:
    changes = exceptions(("W", "20270106", "2"), ("W", "20270116", "1"), ("W", "20280101", "1"))
    _, active = activation(WEEKDAYS_ONLY, changes, FIRST, LAST)
    assert days(active) == [5, 7, 8, 11, 12, 13, 14, 15, 16]


def test_service_can_exist_in_calendar_dates_alone() -> None:
    services, active = activation(
        WEEKDAYS_ONLY.clear(), exceptions(("H", "20270110", "1")), FIRST, LAST
    )
    assert services == ["H"]
    assert days(active) == [10]


@pytest.mark.parametrize("order", [("1", "2"), ("2", "1")])
def test_conflicting_exceptions_do_not_depend_on_file_order(order: tuple[str, str]) -> None:
    changes = exceptions(*(("W", "20270109", kind) for kind in order))
    _, active = activation(WEEKDAYS_ONLY, changes, FIRST, LAST)
    assert 9 in days(active)


def test_unknown_exception_type_is_an_error() -> None:
    with pytest.raises(ValueError, match="exception_type"):
        activation(WEEKDAYS_ONLY, exceptions(("W", "20270106", "3")), FIRST, LAST)


@pytest.mark.parametrize(
    ("day", "origin"),
    [
        (dt.date(2027, 1, 13), "2027-01-12T23:00:00+00:00"),
        (dt.date(2027, 7, 14), "2027-07-13T22:00:00+00:00"),
        # Clocks go forward: noon minus 12 hours is 23:00 of the evening before.
        (dt.date(2027, 3, 28), "2027-03-27T22:00:00+00:00"),
        # Clocks go back: it is the first 01:00 of the day.
        (dt.date(2027, 10, 31), "2027-10-30T23:00:00+00:00"),
    ],
)
def test_service_day_starts_twelve_hours_before_noon(day: dt.date, origin: str) -> None:
    assert service_day_origin(day, "Europe/Berlin").isoformat() == origin
