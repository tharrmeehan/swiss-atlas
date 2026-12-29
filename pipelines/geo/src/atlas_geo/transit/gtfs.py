"""Reads a GTFS Schedule feed and normalises it into deduplicated service patterns.

Nothing here knows about geometry. Rows that break the specification are left out and counted.
"""

import datetime as dt
import shutil
import zipfile
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import polars as pl
from numpy.typing import NDArray

from atlas_geo.report import Report
from atlas_geo.transit.calendar import activation, parse_date

REQUIRED = [
    "agency.txt",
    "stops.txt",
    "routes.txt",
    "trips.txt",
    "stop_times.txt",
    "feed_info.txt",
]
TIME = r"^\d{1,3}:[0-5]\d:[0-5]\d$"
MODES = ["rail", "tram", "bus", "ferry", "cableway"]
# Demand-responsive buses and taxis run only when somebody books them.
ON_REQUEST_TYPES = frozenset({715, 1500, 1501})
# Flags of a call that is not open to everybody, for example an international train at its first
# stop in Switzerland.
NO_BOARDING, NO_ALIGHTING = 1, 2


def mode_of(route_type: int) -> str | None:
    """Mode for a GTFS route type, basic or extended. Codes without a clear mode give `None`."""
    basic = {0: "tram", 1: "tram", 2: "rail", 3: "bus", 4: "ferry", 6: "cableway", 7: "cableway"}
    if route_type in basic:
        return basic[route_type]
    for start, end, mode in [
        (100, 199, "rail"),
        (200, 299, "bus"),
        (400, 499, "tram"),  # metro, drawn together with trams on the map
        (700, 799, "bus"),
        (900, 999, "tram"),
        (1000, 1099, "ferry"),
        (1200, 1299, "ferry"),
        (1300, 1499, "cableway"),
        (1500, 1599, "bus"),
    ]:
        if start <= route_type <= end:
            return mode
    return None


@dataclass(frozen=True)
class Feed:
    """A normalised timetable. Integer columns named `*_idx` point to rows of the other tables."""

    version: str
    timezone: str
    first: dt.date
    last: dt.date
    # number, name, platform, lon, lat
    stops: pl.DataFrame
    # route_id, agency_id, agency, name, category, route_type, mode, on_request
    routes: pl.DataFrame
    # mode, stops (list of stop_idx)
    patterns: pl.DataFrame
    # run, dwell (minutes) and closed (`NO_BOARDING`, `NO_ALIGHTING`), lists with one entry per stop
    profiles: pl.DataFrame
    # pattern_idx, profile_idx, route_idx, headsign, start (minutes), number, mask_idx, mode
    trips: pl.DataFrame
    # distinct sets of service days, mask x day
    masks: NDArray[np.bool_]


def unpack(archive: Path, work: Path) -> Path:
    """Extract the tables, because `stop_times.txt` is too large to hold as text in memory."""
    target = work / "gtfs"
    shutil.rmtree(target, ignore_errors=True)
    target.mkdir(parents=True)
    with zipfile.ZipFile(archive) as bundle:
        missing = set(REQUIRED) - set(bundle.namelist())
        if missing:
            raise ValueError(f"{archive.name} lacks {sorted(missing)}")
        for name in [*REQUIRED, "calendar.txt", "calendar_dates.txt", "frequencies.txt"]:
            if name in bundle.namelist():
                bundle.extract(name, target)
    return target


def table(folder: Path, name: str) -> pl.DataFrame:
    return pl.read_csv(folder / name, infer_schema=False, empty_string_is_null=False)


def load(folder: Path, report: Report) -> Feed:
    info = table(folder, "feed_info.txt").row(0, named=True)
    first, last = parse_date(info["feed_start_date"]), parse_date(info["feed_end_date"])
    agencies = table(folder, "agency.txt")
    zones = agencies["agency_timezone"].unique().to_list()
    if len(zones) != 1:
        raise ValueError(f"a feed must use one timezone, found {sorted(zones)}")

    services, active = activation(
        table(folder, "calendar.txt")
        if (folder / "calendar.txt").exists()
        else pl.DataFrame(schema={"service_id": pl.String}),
        table(folder, "calendar_dates.txt")
        if (folder / "calendar_dates.txt").exists()
        else pl.DataFrame(
            schema=dict.fromkeys(["service_id", "date", "exception_type"], pl.String)
        ),
        first,
        last,
    )
    stops = _stops(table(folder, "stops.txt"))
    routes = _routes(table(folder, "routes.txt"), agencies)
    trips = _trips(folder, routes, services, active, report)
    trips = trips.join(_stop_times(folder, trips, stops, report), on="trip_id")

    # Trips that never call in Switzerland are outside this atlas.
    report.count("transit", trips_dropped_outside_switzerland=int((~trips["swiss"]).sum()))
    trips = trips.filter("swiss")

    patterns = _distinct(trips, ["mode", "stops"], "pattern_idx")
    profiles = _distinct(trips, ["run", "dwell", "closed"], "profile_idx")
    trips = trips.join(patterns, on=["mode", "stops"]).join(profiles, on=["run", "dwell", "closed"])
    merged, masks = _merge_service_days(trips, active, report)
    report.count(
        "transit",
        feed_version=info["feed_version"],
        service_days=active.shape[1],
        trips_used=trips.height,
        trips_after_merging_service_days=merged.height,
        patterns=patterns.height,
        time_profiles=profiles.height,
        service_day_sets=len(masks),
    )
    return Feed(
        version=info["feed_version"],
        timezone=zones[0],
        first=first,
        last=last,
        stops=stops,
        routes=routes,
        patterns=patterns.select("mode", _numbers("stops")),
        profiles=profiles.select(_numbers("run"), _numbers("dwell"), _numbers("closed")),
        trips=merged,
        masks=masks,
    )


def _stops(raw: pl.DataFrame) -> pl.DataFrame:
    """Every stop with the national number of the place it belongs to.

    `didok` is a Swiss addition to the feed. It equals the number in the federal stops file, so
    no stop has to be matched by name or distance.
    """
    if raw["stop_id"].n_unique() != raw.height:
        raise ValueError("stop ids are not unique")
    result = raw.select(
        "stop_id",
        name="stop_name",
        platform="platform_code",
        number=pl.col("didok").cast(pl.Int64, strict=False).fill_null(0),
        lon=pl.col("stop_lon").cast(pl.Float64),
        lat=pl.col("stop_lat").cast(pl.Float64),
    ).sort("stop_id")
    outside = result.filter(
        ~pl.col("lat").is_between(-90, 90) | ~pl.col("lon").is_between(-180, 180)
    )
    if outside.height:
        raise ValueError(f"{outside.height} stops have impossible coordinates")
    return result


def _routes(raw: pl.DataFrame, agencies: pl.DataFrame) -> pl.DataFrame:
    if raw["route_id"].n_unique() != raw.height:
        raise ValueError("route ids are not unique")
    kind = pl.col("route_type").cast(pl.Int32)
    return (
        raw.join(agencies.select("agency_id", agency="agency_name"), on="agency_id", how="left")
        .select(
            "route_id",
            "agency_id",
            "agency",
            name="route_short_name",
            category="route_desc",
            route_type=kind,
            mode=kind.map_elements(mode_of, return_dtype=pl.String),
            on_request=kind.is_in(sorted(ON_REQUEST_TYPES)),
        )
        .sort("route_id")
        .with_row_index("route_idx")
    )


def _trips(
    folder: Path,
    routes: pl.DataFrame,
    services: list[str],
    active: NDArray[np.bool_],
    report: Report,
) -> pl.DataFrame:
    """Trips with a known route, mode and service, without headway-based ones."""
    raw = table(folder, "trips.txt")
    if raw["trip_id"].n_unique() != raw.height:
        raise ValueError("trip ids are not unique")
    joined = raw.join(
        routes.select("route_id", "route_idx", "mode"), on="route_id", how="left"
    ).join(
        pl.DataFrame({"service_id": services, "service_idx": np.arange(len(services))}),
        on="service_id",
        how="left",
    )
    without_reference = joined["route_idx"].is_null() | joined["service_idx"].is_null()
    report.count("transit", trips_in_feed=raw.height)
    report.check(
        "timetable trips reference existing routes and services",
        not without_reference.any(),
        f"{without_reference.sum()} dangling references",
    )
    joined = joined.filter(~without_reference)

    unknown = joined["mode"].is_null()
    report.count("transit", trips_dropped_unknown_mode=int(unknown.sum()))
    joined = joined.filter(~unknown)

    # `exact_times=0` promises a headway, not departures. Inventing departures would break the rule
    # that everything shown is published. No row in the Swiss feed uses exact times.
    if (folder / "frequencies.txt").exists():
        frequencies = table(folder, "frequencies.txt")
        headway = joined["trip_id"].is_in(frequencies["trip_id"].unique().implode())
        dropped = joined.filter(headway).group_by("mode").len().sort("mode")
        report.count(
            "transit",
            trips_dropped_headway_only={mode: count for mode, count in dropped.iter_rows()},
        )
        joined = joined.filter(~headway)

    runs = active.any(axis=1)[joined["service_idx"].to_numpy()]
    report.count("transit", trips_dropped_without_service_day=int((~runs).sum()))
    return joined.filter(pl.Series(runs)).select(
        "trip_id",
        "mode",
        "route_idx",
        "service_idx",
        headsign="trip_headsign",
        # Train numbers are public. Numbers of other modes are internal to the operator.
        number=pl.when(pl.col("mode") == "rail")
        .then(pl.col("trip_short_name").cast(pl.Int64, strict=False))
        .fill_null(0),
    )


def _minutes(column: str) -> pl.Expr:
    parts = pl.col(column).str.split_exact(":", 2)
    return parts.struct[0].cast(pl.Int32) * 60 + parts.struct[1].cast(pl.Int32)


def _stop_times(
    folder: Path, trips: pl.DataFrame, stops: pl.DataFrame, report: Report
) -> pl.DataFrame:
    """One row per valid trip: stops in order, start time, minutes spent running and standing."""
    stop_ids = stops.lazy().select("stop_id", "number").with_row_index("stop_idx")
    arrival, departure = pl.col("arrival_time"), pl.col("departure_time")
    source = pl.scan_csv(folder / "stop_times.txt", infer_schema=False)
    # Both columns are optional, and only the value 1 forbids something.
    given = source.collect_schema().names()
    rules = {
        flag: (pl.col(column) == "1").fill_null(False) if column in given else pl.lit(False)
        for flag, column in ((NO_BOARDING, "pickup_type"), (NO_ALIGHTING, "drop_off_type"))
    }
    rows = (
        source.select(
            "trip_id",
            "arrival_time",
            "departure_time",
            "stop_id",
            "stop_sequence",
            no_boarding=rules[NO_BOARDING],
            no_alighting=rules[NO_ALIGHTING],
        )
        .join(trips.lazy().select("trip_id"), on="trip_id")
        .join(stop_ids, on="stop_id", how="left")
        .with_columns(
            sequence=pl.col("stop_sequence").cast(pl.Int32, strict=False),
            readable=arrival.str.contains(TIME) & departure.str.contains(TIME),
            # The feed gives whole minutes. Seconds would need a finer artifact, so insist on it.
            whole=arrival.str.ends_with(":00") & departure.str.ends_with(":00"),
        )
        .with_columns(
            arrival=pl.when("readable").then(_minutes("arrival_time")),
            departure=pl.when("readable").then(_minutes("departure_time")),
        )
        .sort("trip_id", "sequence")
        .with_columns(before=pl.col("departure").shift(1).over("trip_id"))
        .with_columns(run=(pl.col("arrival") - pl.col("before")).fill_null(0))
        .with_columns(
            dwell=pl.col("departure") - pl.col("arrival"),
            # Nobody boards at the end of a trip or alights at its start, whatever the feed says.
            closed=(
                pl.col("no_boarding") & pl.col("trip_id").eq(pl.col("trip_id").shift(-1))
            ).fill_null(False)
            * NO_BOARDING
            + (pl.col("no_alighting") & pl.col("before").is_not_null()) * NO_ALIGHTING,
        )
    )
    grouped = (
        rows.group_by("trip_id", maintain_order=True)
        .agg(
            length=pl.len(),
            unknown_stop=pl.col("stop_idx").is_null().any(),
            unreadable=(~pl.col("readable").fill_null(False)).any(),
            seconds=(~pl.col("whole").fill_null(True)).any(),
            repeated=pl.col("sequence").n_unique() != pl.len(),
            backwards=(pl.col("run") < 0).any() | (pl.col("dwell") < 0).any(),
            swiss=(pl.col("number") // 100_000 == 85).any(),
            start=pl.col("arrival").first(),
            end=pl.col("departure").last(),
            stops=pl.col("stop_idx").cast(pl.String).str.join(" "),
            run=pl.col("run").cast(pl.String).str.join(" "),
            dwell=pl.col("dwell").cast(pl.String).str.join(" "),
            closed=pl.col("closed").cast(pl.String).str.join(" "),
            calls_without_boarding=(pl.col("closed") & NO_BOARDING > 0).sum(),
            calls_without_alighting=(pl.col("closed") & NO_ALIGHTING > 0).sum(),
        )
        .collect()
    )
    reasons = {
        "single_stop": pl.col("length") < 2,
        "unknown_stop": pl.col("unknown_stop"),
        "unreadable_time": pl.col("unreadable"),
        "time_with_seconds": pl.col("seconds"),
        "repeated_sequence": pl.col("repeated"),
        "time_runs_backwards": pl.col("backwards"),
    }
    rejected = {name: int(grouped.select(rule.sum()).item()) for name, rule in reasons.items()}
    valid = grouped.filter(~pl.any_horizontal(*reasons.values()))
    lost = trips.height - valid.height
    report.count(
        "transit",
        trips_rejected=rejected | {"without_stop_times": trips.height - grouped.height},
        stop_times_used=int(valid["length"].sum()),
        calls_without_boarding=int(valid["calls_without_boarding"].sum()),
        calls_without_alighting=int(valid["calls_without_alighting"].sum()),
        latest_service_minute=int(valid["end"].to_numpy().max(initial=0)),
    )
    report.check(
        "timetable trips have usable stop times",
        lost <= trips.height * 0.001,
        f"{lost} of {trips.height} rejected",
    )
    return valid.select("trip_id", "swiss", "start", "end", "stops", "run", "dwell", "closed")


def _numbers(column: str) -> pl.Expr:
    """`"3 5 8"` → `[3, 5, 8]`. Text is what Polars can group by."""
    return pl.col(column).str.split(" ").cast(pl.List(pl.Int32))


def _distinct(trips: pl.DataFrame, columns: list[str], index: str) -> pl.DataFrame:
    return trips.select(columns).unique().sort(columns).with_row_index(index)


def _merge_service_days(
    trips: pl.DataFrame, active: NDArray[np.bool_], report: Report
) -> tuple[pl.DataFrame, NDArray[np.bool_]]:
    """Join trips that differ only in their service days.

    The feed lists the same journey once per set of days. Such rows are merged when their days do
    not overlap. If they do overlap, two vehicles really are scheduled and both stay.
    """
    key = ["pattern_idx", "profile_idx", "route_idx", "headsign", "number", "start"]
    ordered = trips.select("mode", *key, "service_idx").sort(*key, "service_idx")
    group = ordered.select(pl.struct(key).rle_id()).to_series().to_numpy()
    service = ordered["service_idx"].to_numpy()

    starts = np.flatnonzero(np.r_[True, group[1:] != group[:-1]])
    days = np.zeros((len(starts), active.shape[1]), dtype=np.bool_)
    clash = np.zeros(len(starts), dtype=np.bool_)
    for low in range(0, len(starts), 50_000):
        bounds = starts[low : low + 50_000]
        stop = starts[low + 50_000] if low + 50_000 < len(starts) else len(group)
        runs = np.add.reduceat(
            active[service[bounds[0] : stop]].astype(np.uint16), bounds - bounds[0], axis=0
        )
        days[low : low + len(bounds)] = runs > 0
        clash[low : low + len(bounds)] = (runs > 1).any(axis=1)

    separate = clash[group]
    merged = ordered[starts[~clash]]
    kept = ordered.filter(pl.Series(separate))
    rows = np.vstack([days[~clash], active[kept["service_idx"].to_numpy()]])
    packed, mask = np.unique(np.packbits(rows, axis=1), axis=0, return_inverse=True)
    masks = np.unpackbits(packed, axis=1, count=active.shape[1]).astype(np.bool_)
    report.count("transit", trips_kept_apart_on_shared_days=kept.height)
    return (
        pl.concat([merged, kept])
        .drop("service_idx")
        .with_columns(mask_idx=pl.Series(mask.reshape(-1), dtype=pl.Int64))
        .sort(*key, "mask_idx")
    ), masks
