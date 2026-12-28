"""Which service runs on which day, and when a service day starts.

Rendering code has its own copy of the time rules (`features/mobility/engine/time.ts`). Both follow
the GTFS Schedule reference: a time counts from "noon minus 12 hours" of the service day, which is
midnight except on the two days a year when the clocks change.
"""

import datetime as dt
from zoneinfo import ZoneInfo

import numpy as np
import polars as pl
from numpy.typing import NDArray

WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
_ADDED, _REMOVED = "1", "2"


def parse_date(text: str) -> dt.date:
    return dt.datetime.strptime(text, "%Y%m%d").date()


def service_day_origin(day: dt.date, timezone: str) -> dt.datetime:
    """The instant that service time 00:00 of a day refers to, in UTC."""
    noon = dt.datetime.combine(day, dt.time(12), tzinfo=ZoneInfo(timezone))
    return noon.astimezone(dt.UTC) - dt.timedelta(hours=12)


def activation(
    calendar: pl.DataFrame, exceptions: pl.DataFrame, first: dt.date, last: dt.date
) -> tuple[list[str], NDArray[np.bool_]]:
    """Service ids and a matrix of service x day, from the weekly pattern and its exceptions.

    A feed may define a service in `calendar_dates` alone. Exceptions outside the validity of the
    feed are ignored, because nothing is shown there.
    """
    services = sorted(set(calendar["service_id"]) | set(exceptions["service_id"]))
    row = {service: index for index, service in enumerate(services)}
    days = [first + dt.timedelta(days=offset) for offset in range((last - first).days + 1)]
    weekday = np.array([day.weekday() for day in days])
    ordinal = np.array([day.toordinal() for day in days])
    active = np.zeros((len(services), len(days)), dtype=np.bool_)

    for record in calendar.iter_rows(named=True):
        runs = np.array([record[name] == "1" for name in WEEKDAYS])
        start = parse_date(record["start_date"]).toordinal()
        end = parse_date(record["end_date"]).toordinal()
        active[row[record["service_id"]]] = runs[weekday] & (ordinal >= start) & (ordinal <= end)

    column = pl.DataFrame(
        {"date": [f"{day:%Y%m%d}" for day in days], "day": np.arange(len(days))},
        schema_overrides={"day": pl.Int64},
    )
    known = exceptions.join(column, on="date").with_columns(
        row=pl.col("service_id").replace_strict(row, return_dtype=pl.Int64)
    )
    unexpected = set(known["exception_type"]) - {_ADDED, _REMOVED}
    if unexpected:
        raise ValueError(f"unknown exception_type {sorted(unexpected)}")
    # An addition wins over a removal of the same service and day, whatever the file order.
    for kind, value in ((_REMOVED, False), (_ADDED, True)):
        part = known.filter(pl.col("exception_type") == kind)
        active[part["row"].to_numpy(), part["day"].to_numpy()] = value
    return services, active
