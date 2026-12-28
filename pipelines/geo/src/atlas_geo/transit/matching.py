"""Finds a path for every pair of consecutive stops, and refuses the ones that are not plausible."""

from dataclasses import dataclass
from typing import Any

import numpy as np
import polars as pl
import shapely

from atlas_geo.report import Report
from atlas_geo.transit.gtfs import Feed
from atlas_geo.transit.network import Ints, Network, Routing, route, snap
from atlas_geo.transit.networks import RULES

# A way this much longer than the one along single tracks shows that the preferred network lacks a
# connection there. In the edition of October 2026 this finds three gaps and nothing else.
GAP_FACTOR, GAP_BASE_M = 1.3, 500.0

# Published minutes are cut off, so a leg may last up to a minute longer than it says.
MINUTE_SLACK = 1


@dataclass(frozen=True)
class ModePaths:
    """Patterns of one mode and their paths. A leg is the way from one stop to the next."""

    # Rows of `Feed.patterns`, and where each one starts in the flat stop list.
    patterns: Ints
    first: Ints
    stops: Ints
    # Row of `lines` for the leg that starts at a stop, or -1.
    legs: Ints
    lines: Any


def match(mode: str, feed: Feed, points: Any, networks: list[Network], report: Report) -> ModePaths:
    """Try every network and keep, per pattern, the one that explains most of its legs.

    A vehicle cannot change networks on the way, because they differ in gauge. Among networks that
    explain a pattern equally well, the lower rank wins, then the shorter way.
    """
    rules = RULES[mode]
    selected = feed.patterns.with_row_index("pattern").filter(pl.col("mode") == mode)
    patterns = selected["pattern"].to_numpy().astype(np.int64)
    length = selected["stops"].list.len().to_numpy().astype(np.int64)
    first = np.r_[0, np.cumsum(length)]
    stops = (
        selected.select("stops")
        .explode("stops", empty_as_null=False)
        .to_series()
        .to_numpy()
        .astype(np.int64)
    )
    used, local = np.unique(stops, return_inverse=True)
    places, numbers = points[used], feed.stops["number"].to_numpy()[used]
    minutes = _typical_minutes(feed, patterns, first)
    is_leg = np.ones(len(stops), dtype=np.bool_)
    is_leg[first[1:] - 1] = False

    def limits(origin: Ints, destination: Ints) -> Any:
        straight = shapely.distance(places[origin], places[destination])
        if np.isinf(rules.search_per_m):
            return np.full(len(straight), np.inf)
        return rules.search_base + rules.search_per_m * straight

    attempts: list[tuple[Routing, Ints]] = []
    for network in networks:
        candidates = snap(
            network,
            places,
            numbers,
            tolerance_m=rules.tolerance_m,
            margin_m=rules.margin_m,
            limit=rules.limit,
            penalty_per_m=rules.penalty_per_m,
        )
        routing = route(network, candidates, first, local, limits)
        # The extra entry answers for positions without a leg, which have the row -1.
        plausible = np.r_[_plausible(mode, routing, minutes, places), False]
        legs = np.where(plausible[routing.leg_of], routing.leg_of, -1)
        attempts.append((routing, legs))
    _refuse_gaps(mode, networks, attempts, report)

    lost = [
        np.add.reduceat((legs < 0) & is_leg, first[:-1], dtype=np.int64) for _, legs in attempts
    ]
    best = np.array(
        [
            min(
                range(len(networks)),
                key=lambda n: (lost[n][row], networks[n].rank, attempts[n][0].cost[row]),
            )
            for row in range(len(patterns))
        ]
    )
    legs, lines = _collect(attempts, np.repeat(best, length))
    _count(mode, feed, stops, first, legs, is_leg, attempts, best, report)
    return ModePaths(patterns, first, stops, legs, lines)


def _refuse_gaps(
    mode: str, networks: list[Network], attempts: list[tuple[Routing, Ints]], report: Report
) -> None:
    """Drop ways of the preferred networks that only exist because a connection is missing."""

    def lengths(routing: Routing, legs: Ints) -> Any:
        length = np.r_[shapely.length(routing.paths), np.inf]
        return length[legs]

    fallback = [
        lengths(*attempt)
        for network, attempt in zip(networks, attempts, strict=True)
        if network.rank > 0
    ]
    if not fallback:
        return
    longest = GAP_FACTOR * np.min(fallback, axis=0) + GAP_BASE_M
    refused = 0
    for network, (routing, legs) in zip(networks, attempts, strict=True):
        if network.rank == 0:
            detour = (legs >= 0) & (lengths(routing, legs) > longest)
            refused += len(np.unique(legs[detour]))
            legs[detour] = -1
    report.count(f"transit_paths_{mode}", detours_around_gaps_refused=refused)


def _typical_minutes(feed: Feed, patterns: Ints, first: Ints) -> Any:
    """Median published minutes for every leg position, over the distinct time profiles."""
    combos = feed.trips.select("pattern_idx", "profile_idx").unique()
    row = pl.DataFrame({"pattern_idx": patterns, "low": first[:-1]})
    runs = (
        combos.with_columns(pl.col("pattern_idx").cast(pl.Int64))
        .join(row, on="pattern_idx")
        .join(
            feed.profiles.select("run").with_row_index("profile_idx"),
            on="profile_idx",
        )
        .with_columns(position=pl.int_ranges(0, pl.col("run").list.len()))
        .explode("run", "position", empty_as_null=False)
        # The run to a stop belongs to the leg that starts one position earlier.
        .filter(pl.col("position") > 0)
        .group_by(place=pl.col("low") + pl.col("position") - 1)
        .agg(pl.col("run").median())
    )
    result = np.zeros(first[-1])
    result[runs["place"].to_numpy()] = runs["run"].to_numpy()
    return result


def _plausible(mode: str, routing: Routing, minutes: Any, places: Any) -> Any:
    rules = RULES[mode]
    if not len(routing.paths):
        return np.zeros(0, dtype=np.bool_)
    found = routing.leg_of >= 0
    slowest = (
        pl.DataFrame({"leg": routing.leg_of[found], "minutes": minutes[found]})
        .group_by("leg")
        .agg(pl.col("minutes").median())
        .sort("leg")
    )
    length = shapely.length(routing.paths)
    straight = shapely.distance(places[routing.origin], places[routing.destination])
    speed = length / 1000 / ((slowest["minutes"].to_numpy() + MINUTE_SLACK) / 60)
    return (speed <= rules.top_speed_kmh) & (
        length <= rules.detour * straight + rules.detour_base_m
    )


def _collect(attempts: list[tuple[Routing, Ints]], network: Ints) -> tuple[Ints, Any]:
    """Number the legs in use across networks, in a stable order."""
    result = np.full(len(network), -1)
    lines = []
    total = 0
    for index, (routing, legs) in enumerate(attempts):
        mine = (network == index) & (legs >= 0)
        rows, number = np.unique(legs[mine], return_inverse=True)
        result[mine] = total + number.reshape(-1)
        lines.append(routing.paths[rows])
        total += len(rows)
    return result, np.concatenate(lines)


def _count(
    mode: str,
    feed: Feed,
    stops: Ints,
    first: Ints,
    legs: Ints,
    is_leg: Any,
    attempts: list[tuple[Routing, Ints]],
    best: Ints,
    report: Report,
) -> None:
    swiss = feed.stops["number"].to_numpy()[stops] // 100_000 == 85
    pairs = np.column_stack([stops, np.r_[stops[1:], -1]])[is_leg]
    at_home = (swiss & np.r_[swiss[1:], False])[is_leg]
    matched = legs[is_leg] >= 0
    unique, index = np.unique(pairs, axis=0, return_inverse=True)
    index = index.reshape(-1)
    fine = np.zeros(len(unique), dtype=np.bool_)
    fine[index[matched]] = True
    inside = np.zeros(len(unique), dtype=np.bool_)
    inside[index[at_home]] = True
    snapped = np.concatenate([routing.snap_m for routing, _ in attempts])
    share = float(fine[inside].mean()) if inside.any() else 1.0
    report.count(
        f"transit_paths_{mode}",
        stop_pairs=len(unique),
        stop_pairs_with_path=int(fine.sum()),
        stop_pairs_in_switzerland=int(inside.sum()),
        stop_pairs_in_switzerland_with_path=int((fine & inside).sum()),
        patterns=len(first) - 1,
        patterns_with_complete_path=int(
            np.logical_and.reduceat((legs >= 0) | ~is_leg, first[:-1]).sum()
        ),
        patterns_by_network=[int(count) for count in np.bincount(best, minlength=len(attempts))],
        implausible_paths_refused=int(
            sum(((routing.leg_of >= 0) & (kept < 0)).sum() for routing, kept in attempts)
        ),
        stop_offset_p95_m=round(float(np.quantile(snapped, 0.95)), 1) if len(snapped) else None,
    )
    report.check(
        f"{mode}: stop pairs in Switzerland have a path",
        share >= MINIMUM_SHARE[mode],
        f"{share:.2%}, required {MINIMUM_SHARE[mode]:.0%}",
    )


# A drop below these shares means that a source changed in a way nobody has looked at.
MINIMUM_SHARE = {"rail": 0.98, "tram": 0.98, "bus": 0.98, "ferry": 0.95, "cableway": 0.95}
