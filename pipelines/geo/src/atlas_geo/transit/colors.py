"""Decides which published colour belongs to which line of the timetable.

A label such as S1 or 12 is used by many lines in Switzerland, so it never decides alone. A colour
is assigned through a journey that both files list under the same id, or through operator, label and
region together. Everything else stays without a colour and says why.
"""

import re
from collections import Counter, defaultdict
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import get_args

import geopandas as gpd
import numpy as np
import polars as pl
import shapely
from numpy.typing import NDArray

from atlas_geo.adapters import colors as adapters
from atlas_geo.adapters.colors import LineColors
from atlas_geo.contracts import (
    ColorAuthority,
    ColorCoverage,
    ColorGap,
    ColorMatch,
    ColorRegistry,
    ColorSource,
    LineColor,
    Source,
    TransitLine,
    TransitMode,
)
from atlas_geo.report import Report
from atlas_geo.transit import gtfs


@dataclass(frozen=True)
class Origin:
    """A source of colours. A lower rank wins; two sources of one rank must agree."""

    dataset_id: str
    authority: ColorAuthority
    matched_by: ColorMatch
    rank: int
    read: Callable[[Path], LineColors]


HRDF = "ski.timetable-2027-hrdf"
ZVV = "zvv.timetable-2027"
COMMUNITY = "traewelling.line-colors"
ORIGINS = (
    Origin(HRDF, "official", "journey", 1, adapters.hrdf),
    Origin(ZVV, "official", "journey", 1, adapters.gtfs),
    Origin(COMMUNITY, "community", "operator_line", 2, adapters.community),
)


@dataclass(frozen=True)
class Network:
    """Where the lines of a community network run. Both conditions have to hold."""

    # At least half of the stops lie here.
    cantons: frozenset[str] | None = None
    # One of these places is served, by national number.
    hubs: frozenset[int] | None = None


ONE_REGION = Network()
BASEL = Network(hubs=frozenset({8500010, 8500090, 8500026}))  # SBB, Badischer Bahnhof, Sissach
LUCERNE = Network(hubs=frozenset({8505000, 8505004}))  # Luzern, Arth-Goldau
BERN = Network(hubs=frozenset({8507000}))

# SBB, BLS and PostAuto use the same label in several regions, so their networks need a place. The
# other operators run one network each, and long-distance labels are unique in the country. A
# network that is not listed here is new to this atlas and stays unused until somebody checks it.
NETWORKS: Mapping[str, Network] = {
    "s-bahn-basel": BASEL,
    "s-bahn-bern-bls": BERN,
    "s-bahn-zentralschweiz-bls": LUCERNE,
    "s-bahn-zentralschweiz-sbb": LUCERNE,
    "mobiju-pag": Network(cantons=frozenset({"JU"})),
    "tnw-pag": Network(cantons=frozenset({"BS", "BL", "SO", "AG"})),
    **dict.fromkeys(
        [
            "schweiz-fernverkehr-bls",
            "schweiz-fernverkehr-sbb",
            "schweiz-fernverkehr-sob",
            "afo",
            "jac",
            "liemobil",
            "mgsa",
            "ostwind-ab",
            "ostwind-vbsh",
            "rhb",
            "s-bahn-bern-rbs",
            "s-bahn-zentralschweiz-zb",
            "tnw-aagl",
            "tnw-blt",
            "tnw-bvb",
            "tpg",
            "transn",
            "zvv-vbz",
        ],
        ONE_REGION,
    ),
}

# Journeys of a route that have to lead to coloured records.
LINKED_SHARE = 0.8
# Two routes with one operator and label are the same line when they share this many places.
SHARED_PLACES = 2
# A pair of colours on this many lines of a source is the look of a network or an operator.
SHARED_BY = 8
_PERIOD = re.compile(r"-j\d+-\d+$")

Colors = tuple[str, str | None, str | None]


@dataclass(frozen=True)
class Route:
    """What the matching has to know about a route of the timetable."""

    id: str
    agency_id: str
    agency: str
    label: str
    category: str
    mode: TransitMode
    # National numbers of all places it serves.
    places: frozenset[int]
    # Places by canton. Places abroad or outside the build are not counted.
    cantons: Mapping[str, int]
    # Scheduled trips over the whole validity.
    trips: int
    # First and last stop of the pattern with the most trips.
    ends: tuple[str, str]


@dataclass(frozen=True)
class Assigned:
    origin: Origin
    record: str
    colors: Colors


Outcome = Assigned | ColorGap


def journeys(folder: Path) -> pl.DataFrame:
    """Route and Swiss Journey ID of the trips that have one."""
    return (
        pl.scan_csv(folder / "trips.txt", infer_schema=False)
        .select("route_id", journey_id="original_trip_id")
        .filter(pl.col("journey_id").fill_null("") != "")
        .unique()
        .collect()
    )


def build(
    journeys: pl.DataFrame,
    feed: gtfs.Feed,
    timetable_id: str,
    places: NDArray[np.object_],
    cantons: gpd.GeoDataFrame,
    inputs: Mapping[str, Path],
    manifest: Mapping[str, Source],
    report: Report,
) -> ColorRegistry:
    routes = describe_routes(feed, places, cantons)
    known = journeys.filter(pl.col("route_id").is_in([route.id for route in routes]))
    read = [(origin, origin.read(inputs[origin.dataset_id])) for origin in ORIGINS]
    for origin, source in read:
        if source.first is not None:
            report.check(
                f"colours of {origin.dataset_id} belong to the period of the timetable",
                (source.first, source.last) == (feed.first, feed.last),
                f"{source.first} to {source.last}",
            )
    slnids = {
        route: record for origin, source in read for route, record in _slnids(source, known).items()
    }
    outcomes, offers = resolve(routes, known, read, report)
    lines = group_lines(routes, outcomes, slnids, _shared(read))
    registry = ColorRegistry(
        schema_version="1.0",
        timetable_dataset_id=timetable_id,
        feed_version=feed.version,
        sources=[
            _describe(origin, source, journeys, outcomes, manifest[origin.dataset_id])
            for origin, source in read
        ],
        lines=lines,
        coverage=_coverage(routes, outcomes, lines),
    )
    _report(registry, routes, outcomes, offers, read, report)
    return registry


def describe_routes(
    feed: gtfs.Feed, places: NDArray[np.object_], cantons: gpd.GeoDataFrame
) -> list[Route]:
    """Every route with trips in the atlas. `cantons` has a `code` and a geometry per row."""
    row, area = shapely.STRtree(cantons.geometry.values).query(places, predicate="intersects")
    canton = np.full(len(places), "", dtype=object)
    canton[row] = cantons["code"].to_numpy()[area]
    numbers = feed.stops["number"].to_numpy()
    days = pl.Series(feed.masks.sum(axis=1).astype(np.int64))
    trips = feed.trips.with_columns(runs=days[feed.trips["mask_idx"]])
    served = trips.select("route_idx", "pattern_idx").unique()
    stops = (
        served.with_columns(stops=feed.patterns["stops"][served["pattern_idx"]])
        .explode("stops", empty_as_null=False)
        .group_by("route_idx")
        .agg(pl.col("stops").unique())
    )
    most = (
        trips.group_by("route_idx", "pattern_idx")
        .agg(pl.col("runs").sum())
        .sort("runs", "pattern_idx", descending=[True, False])
        .unique("route_idx", keep="first", maintain_order=True)
    )
    ends = {
        route: (feed.stops["name"][pattern[0]], feed.stops["name"][pattern[-1]])
        for route, pattern in zip(
            most["route_idx"], feed.patterns["stops"][most["pattern_idx"]], strict=True
        )
    }
    runs = dict(trips.group_by("route_idx").agg(pl.col("runs").sum()).iter_rows())
    result = []
    for route_idx, rows in stops.sort("route_idx").iter_rows():
        info = feed.routes.row(route_idx, named=True)
        by_place = {int(numbers[stop]): str(canton[stop]) for stop in rows}
        result.append(
            Route(
                id=info["route_id"],
                agency_id=info["agency_id"],
                agency=info["agency"],
                label=info["name"],
                category=info["category"],
                mode=info["mode"],
                places=frozenset(by_place),
                cantons=Counter(code for code in by_place.values() if code),
                trips=int(runs[route_idx]),
                ends=ends[route_idx],
            )
        )
    return result


# --- matching ---------------------------------------------------------------------------------


def resolve(
    routes: list[Route],
    journeys: pl.DataFrame,
    read: Iterable[tuple[Origin, LineColors]],
    report: Report,
) -> tuple[dict[str, Outcome], dict[str, list[Assigned]]]:
    """The colour of every route, or the reason why it has none, and all colours on offer."""
    offers: dict[str, list[Assigned]] = defaultdict(list)
    ambiguous: dict[str, int] = {}
    for origin, source in read:
        if origin.matched_by == "journey":
            found, unclear = match_journeys(journeys, source)
        else:
            found, unclear = match_lines(routes, source, report)
        for route_id, (record, colors) in found.items():
            offers[route_id].append(Assigned(origin, record, colors))
        for route_id in unclear:
            ambiguous[route_id] = min(origin.rank, ambiguous.get(route_id, origin.rank))

    outcomes: dict[str, Outcome] = {}
    for route in routes:
        best = min((offer.origin.rank for offer in offers[route.id]), default=None)
        unclear_rank = ambiguous.get(route.id)
        if unclear_rank is not None and (best is None or unclear_rank <= best):
            # A weaker source must not decide what a stronger one leaves open.
            outcomes[route.id] = "ambiguous"
        elif best is None:
            outcomes[route.id] = "not_published"
        else:
            equal = [offer for offer in offers[route.id] if offer.origin.rank == best]
            same = len({offer.colors[:2] for offer in equal}) == 1
            outcomes[route.id] = equal[0] if same else "conflict"
    return outcomes, offers


def match_journeys(
    journeys: pl.DataFrame, source: LineColors
) -> tuple[dict[str, tuple[str, Colors]], set[str]]:
    """Routes whose journeys the source lists under a line with a colour."""
    totals = dict(journeys.group_by("route_id").len().iter_rows())
    linked = (
        journeys.join(source.links, on="journey_id")
        .join(source.records.filter(pl.col("background").is_not_null()), on="record")
        .group_by("route_id", "record", "background", "text", "border")
        .agg(pl.col("journey_id").n_unique())
        .sort("route_id", "journey_id", "record", descending=[False, True, False])
    )
    by_route: dict[str, list[tuple[str, Colors, int]]] = defaultdict(list)
    for route, record, background, text, border, count in linked.iter_rows():
        by_route[route].append((record, (background, text, border), count))
    found, unclear = {}, set()
    for route, options in by_route.items():
        if len({colors for _, colors, _ in options}) > 1:
            unclear.add(route)
        elif max(count for *_, count in options) >= LINKED_SHARE * totals[route]:
            found[route] = options[0][:2]
        else:
            unclear.add(route)
    return found, unclear


def match_lines(
    routes: list[Route], source: LineColors, report: Report
) -> tuple[dict[str, tuple[str, Colors]], set[str]]:
    """Routes with the operator, the label and the region of a record."""
    by_name: dict[tuple[str, str], list[Route]] = defaultdict(list)
    for route in routes:
        if route.label:
            by_name[route.agency_id, _plain(route.label)].append(route)

    offers: dict[str, list[tuple[str, Colors]]] = defaultdict(list)
    unclear: set[str] = set()
    reasons: Counter[str] = Counter()
    for row in source.records.iter_rows(named=True):
        network = NETWORKS.get(row["network"])
        if network is None:
            reasons["network_not_checked"] += 1
            continue
        named = by_name[row["agency_id"], _plain(row["label"])]
        fitting = [route for route in named if fits(route, network)]
        if not named:
            reasons["no_such_line_of_operator"] += 1
        elif not fitting:
            reasons["line_runs_elsewhere"] += 1
        elif len(set(connect(fitting).values())) > 1:
            reasons["several_lines_with_this_name"] += 1
            unclear.update(route.id for route in fitting)
        else:
            reasons["matched"] += 1
            colors = (row["background"], row["text"], row["border"])
            for route in fitting:
                offers[route.id].append((row["record"], colors))
    report.count("transit_color_records", community=dict(sorted(reasons.items())))

    found = {}
    for route_id, options in offers.items():
        if len({colors for _, colors in options}) == 1:
            found[route_id] = options[0]
        else:
            unclear.add(route_id)
    return {key: value for key, value in found.items() if key not in unclear}, unclear


def fits(route: Route, network: Network) -> bool:
    if network.hubs is not None and not route.places & network.hubs:
        return False
    if network.cantons is None:
        return True
    inside = sum(count for code, count in route.cantons.items() if code in network.cantons)
    return inside > 0 and inside * 2 >= sum(route.cantons.values())


def connect(routes: list[Route]) -> dict[str, str]:
    """Route → first route of its line. Lines of one operator, label and mode share places."""
    first = {route.id: route.id for route in routes}

    def root(route: str) -> str:
        while first[route] != route:
            route = first[route]
        return route

    groups: dict[tuple[str, str, str], list[Route]] = defaultdict(list)
    for route in routes:
        groups[route.agency_id, route.label, route.mode].append(route)
    for (_, label, _), members in groups.items():
        if not label:
            continue
        for index, one in enumerate(members):
            for other in members[:index]:
                if len(one.places & other.places) >= SHARED_PLACES:
                    low, high = sorted((root(one.id), root(other.id)))
                    first[high] = low
    return {route.id: root(route.id) for route in routes}


def _plain(label: str) -> str:
    """The community list writes `IC 1` where the timetable has `IC1`."""
    return "".join(label.split())


# --- lines ------------------------------------------------------------------------------------


def group_lines(
    routes: list[Route],
    outcomes: Mapping[str, Outcome],
    slnids: Mapping[str, str],
    shared: Mapping[str, set[Colors]],
) -> list[TransitLine]:
    """Routes that are one line and got the same answer, under the number of the line directory.

    Without such a number the first route names the line. That is only stable within one timetable.
    """
    line_of = connect(routes)
    groups: dict[tuple[str, Outcome], list[Route]] = defaultdict(list)
    for route in routes:
        groups[line_of[route.id], outcomes[route.id]].append(route)
    numbers = [
        next(iter(found)) if len(found) == 1 else None
        for found in ({slnids.get(route.id) for route in members} for members in groups.values())
    ]
    repeated = Counter(numbers)
    lines = []
    for ((_, outcome), members), slnid in zip(groups.items(), numbers, strict=True):
        ids = sorted(route.id for route in members)
        unique = slnid is not None and repeated[slnid] == 1
        lines.append(
            TransitLine(
                id=str(slnid) if unique else f"gtfs:{_PERIOD.sub('', ids[0])}",
                slnid=slnid,
                label=members[0].label,
                mode=members[0].mode,
                category=members[0].category,
                agency=members[0].agency,
                ends=max(members, key=lambda route: route.trips).ends,
                routes=ids,
                color=_color(outcome, shared) if isinstance(outcome, Assigned) else None,
                gap=None if isinstance(outcome, Assigned) else outcome,
            )
        )
    return sorted(lines, key=lambda line: (line.mode, line.agency, line.label, line.id))


def _color(assigned: Assigned, shared: Mapping[str, set[Colors]]) -> LineColor:
    background, text, border = assigned.colors
    dataset = assigned.origin.dataset_id
    return LineColor(
        background=background,
        text=text,
        border=border,
        dataset_id=dataset,
        record=assigned.record,
        authority=assigned.origin.authority,
        matched_by=assigned.origin.matched_by,
        scope="shared" if assigned.colors in shared[dataset] else "line",
    )


def _shared(read: Iterable[tuple[Origin, LineColors]]) -> dict[str, set[Colors]]:
    result = {}
    for origin, source in read:
        pairs = Counter(
            source.records.filter(pl.col("background").is_not_null())
            .select("background", "text", "border")
            .iter_rows()
        )
        result[origin.dataset_id] = {pair for pair, count in pairs.items() if count >= SHARED_BY}
    return result


def _slnids(source: LineColors, journeys: pl.DataFrame) -> dict[str, str]:
    """Routes all of whose linked journeys belong to one line of the national directory."""
    numbered = source.records.filter(pl.col("slnid").is_not_null()).select("record", "slnid")
    found = (
        journeys.join(source.links, on="journey_id")
        .join(numbered, on="record")
        .group_by("route_id")
        .agg(pl.col("slnid").unique())
        .filter(pl.col("slnid").list.len() == 1)
    )
    return {route: slnids[0] for route, slnids in found.iter_rows()}


# --- description ------------------------------------------------------------------------------


def _describe(
    origin: Origin,
    source: LineColors,
    journeys: pl.DataFrame,
    outcomes: Mapping[str, Outcome],
    pinned: Source,
) -> ColorSource:
    used = {
        outcome.record
        for outcome in outcomes.values()
        if isinstance(outcome, Assigned) and outcome.origin == origin
    }
    linked = source.links["journey_id"].unique()
    return ColorSource(
        dataset_id=origin.dataset_id,
        version=pinned.version,
        authority=origin.authority,
        matched_by=origin.matched_by,
        rank=origin.rank,
        first_date=source.first.isoformat() if source.first else None,
        last_date=source.last.isoformat() if source.last else None,
        records=source.records.height,
        records_with_color=source.records.filter(pl.col("background").is_not_null()).height,
        records_with_text=source.records.filter(pl.col("text").is_not_null()).height,
        records_used=len(used),
        journeys=len(linked) or None,
        journeys_in_timetable=int(linked.is_in(journeys["journey_id"].implode()).sum())
        if len(linked)
        else None,
        rejected=dict(sorted(source.rejected.items())),
    )


def _authority(outcome: Outcome | None) -> ColorAuthority | None:
    return outcome.origin.authority if isinstance(outcome, Assigned) else None


def _coverage(
    routes: list[Route], outcomes: Mapping[str, Outcome], lines: list[TransitLine]
) -> list[ColorCoverage]:
    result = []
    for mode in get_args(TransitMode):
        for authority in (*get_args(ColorAuthority), None):
            chosen = [
                route
                for route in routes
                if route.mode == mode and _authority(outcomes[route.id]) == authority
            ]
            result.append(
                ColorCoverage(
                    mode=mode,
                    authority=authority,
                    lines=sum(
                        line.mode == mode
                        and (line.color.authority if line.color else None) == authority
                        for line in lines
                    ),
                    routes=len(chosen),
                    trips=sum(route.trips for route in chosen),
                )
            )
    return result


def _report(
    registry: ColorRegistry,
    routes: list[Route],
    outcomes: Mapping[str, Outcome],
    offers: Mapping[str, list[Assigned]],
    read: Iterable[tuple[Origin, LineColors]],
    report: Report,
) -> None:
    ids = [line.id for line in registry.lines]
    report.check(
        "every route belongs to exactly one line",
        len(ids) == len(set(ids))
        and sorted(route for line in registry.lines for route in line.routes)
        == sorted(route.id for route in routes),
        f"{len(routes)} routes, {len(ids)} lines",
    )
    for source in registry.sources:
        if source.journeys and source.journeys_in_timetable is not None:
            share = source.journeys_in_timetable / source.journeys
            report.check(
                f"journeys of {source.dataset_id} are those of the timetable",
                share >= 0.95,
                f"{share:.2%} of {source.journeys}",
            )
    both = [
        {offer.origin.authority: offer.colors[0] for offer in options}
        for options in offers.values()
        if len({offer.origin.authority for offer in options}) == 2
    ]
    report.count(
        "transit_colors",
        routes=len(routes),
        lines=len(ids),
        lines_with_number_of_the_directory=sum(line.slnid is not None for line in registry.lines),
        routes_by_outcome=dict(
            sorted(
                Counter(
                    f"{outcome.origin.dataset_id}"
                    if isinstance(outcome, Assigned)
                    else str(outcome)
                    for outcome in outcomes.values()
                ).items()
            )
        ),
        lines_with_a_shared_color=sum(
            line.color is not None and line.color.scope == "shared" for line in registry.lines
        ),
        routes_with_both_authorities=len(both),
        of_these_with_the_same_background=sum(
            pair["official"] == pair["community"] for pair in both
        ),
        ambiguous_lines=sorted(
            f"{line.agency}: {line.label}" for line in registry.lines if line.gap == "ambiguous"
        ),
        conflicting_lines=sorted(
            f"{line.agency}: {line.label}" for line in registry.lines if line.gap == "conflict"
        ),
    )
    report.count(
        "transit_color_records",
        **{
            origin.dataset_id: {
                "records": source.records.height,
                "with_background": source.records["background"].is_not_null().sum(),
                "with_text": source.records["text"].is_not_null().sum(),
                "without_colour": source.records["background"].is_null().sum(),
                "black_or_white_background": source.records["background"]
                .is_in(["#000000", "#ffffff"])
                .sum(),
                **source.rejected,
            }
            for origin, source in read
        },
    )
