"""A day of traffic: millions of cars that share roads of limited capacity.

At the end of a road, cars leave one after the other, at most as many as its lanes let through. This
is a point queue: cars wait without taking up room, so a jam does not block the roads behind it.

The simulation decides how long the average car waits at every road at every time of day. These
averages are what is published, and every car of the published day drives through them. A reader who
has the routes and the averages therefore gets the same times to the millisecond.
"""

from dataclasses import dataclass
from typing import Any

import numba
import numpy as np

from atlas_geo.roads import profile
from atlas_geo.roads.config import Assumptions
from atlas_geo.roads.graph import RoadNetwork
from atlas_geo.roads.search import SHARE, Delays, Routes, delay_at

HOUR_MS = 3_600_000
DAY_MS = 24 * HOUR_MS
BIN_MS = 300_000
BINS = DAY_MS // BIN_MS
WINDOW_MS = 900_000
WINDOWS = DAY_MS // WINDOW_MS
# Roads that never get this close to their capacity cannot have a queue worth telling.
_BUSY = 0.5
# Nobody expects a longer wait at one road, however bad the day before was.
_WORST_MS = 1_200_000
# Shorter average waits are left out of the published day, longer ones are cut off.
_LEAST_MS, _MOST_MS = 1000, 6_000_000


@dataclass(frozen=True)
class Chain:
    """Which drive comes next for the same car and for the same person, or -1.

    `order` puts the drives of a household one after the other, by planned departure. Household h
    owns the rows first[h]:first[h + 1] of it.
    """

    order: Any
    first: Any
    car_next: Any
    person_next: Any


def capacity(network: RoadNetwork, assumptions: Assumptions) -> Any:
    """Cars per hour that can leave each directed edge."""
    segments = network.segments
    lane = np.array([assumptions.lane_capacity[kind] for kind in profile.KIND_ORDER])
    # Values by kind of road already allow for its junctions. A signal has a law of its own.
    signal = assumptions.saturation * assumptions.green_share
    per_lane = np.where(network.signal, signal, np.repeat(lane[segments.kind], 2))
    return per_lane * segments.lanes.reshape(-1)


def chain(household: Any, car: Any, person: Any, departure: Any) -> Chain:
    order = np.lexsort((np.arange(len(household)), departure, household))
    ordered = household[order]
    first = np.flatnonzero(np.r_[True, ordered[1:] != ordered[:-1]]) if len(order) else order
    first = np.r_[first, len(order)].astype(np.int64)
    car_next, person_next = _links(order, first, car.astype(np.int64), person.astype(np.int64))
    return Chain(order, first, car_next, person_next)


@numba.njit(cache=True, parallel=True)
def _links(order, first, car, person):  # type: ignore[no-untyped-def]
    car_next = np.full(len(order), np.int32(-1), np.int32)
    person_next = np.full(len(order), np.int32(-1), np.int32)
    for group in numba.prange(len(first) - 1):
        for place in range(first[group], first[group + 1]):
            drive = order[place]
            for later in range(place + 1, first[group + 1]):
                other = order[later]
                if car_next[drive] < 0 and car[other] == car[drive]:
                    car_next[drive] = other
                if person_next[drive] < 0 and person[other] == person[drive]:
                    person_next[drive] = other
                if car_next[drive] >= 0 and person_next[drive] >= 0:
                    break
    return car_next, person_next


# --- one car after the other ----------------------------------------------------------------------


@numba.njit(cache=True, inline="always")
def _moving(whole, first, begin, end, drive, row, edge):  # type: ignore[no-untyped-def]
    """Milliseconds of movement on one row of a route."""
    low = begin[drive] if row == first[drive] else 0
    high = end[drive] if row == first[drive + 1] - 1 else SHARE
    return whole[edge] * high // SHARE - whole[edge] * low // SHARE


@numba.njit(cache=True, parallel=True)
def _times(  # type: ignore[no-untyped-def]
    order, groups, car_next, person_next, planned, first, edge, lost, begin, end, whole,
    wait_row, wait_bins, bin_ms,
):  # fmt: skip
    """When every drive really starts and ends, for given waits."""
    start = planned.copy()
    arrival = np.zeros(len(planned), np.int64)
    waited = np.zeros(len(planned), np.int64)
    for group in numba.prange(len(groups) - 1):
        for place in range(groups[group], groups[group + 1]):
            drive = order[place]
            # Starts are whole seconds, so that files can store them as such.
            time = -(-start[drive] // 1000) * 1000
            start[drive] = time
            for row in range(first[drive], first[drive + 1]):
                along = edge[row]
                time += _moving(whole, first, begin, end, drive, row, along)
                if row + 1 < first[drive + 1]:
                    wait = delay_at(wait_row, wait_bins, bin_ms, along, time)
                    waited[drive] += wait
                    time += wait + lost[row]
            arrival[drive] = time
            for other in (car_next[drive], person_next[drive]):
                if other >= 0:
                    start[other] = max(start[other], time)
    return start, arrival, waited


def times(
    network: RoadNetwork, routes: Routes, links: Chain, planned: Any, delays: Delays | None = None
) -> tuple[Any, Any, Any]:
    """Start, arrival and time spent in queues of every drive, in ms since midnight."""
    whole = network.segments.milliseconds.reshape(-1)
    delays = delays or Delays.none(len(whole))
    result: tuple[Any, Any, Any] = _times(
        links.order, links.first, links.car_next, links.person_next, planned, routes.first,
        routes.edge, routes.lost, routes.begin, routes.end, whole,
        delays.row, delays.bins, delays.bin_ms,
    )  # fmt: skip
    return result


@numba.njit(cache=True, parallel=True)
def _free(start, first, edge, lost, begin, end, whole):  # type: ignore[no-untyped-def]
    arrival = start.copy()
    for drive in numba.prange(len(start)):
        for row in range(first[drive], first[drive + 1]):
            arrival[drive] += _moving(whole, first, begin, end, drive, row, edge[row]) + lost[row]
    return arrival


def arrivals(network: RoadNetwork, routes: Routes, start: Any) -> Any:
    """When every drive would end without any queue."""
    return _free(
        start, routes.first, routes.edge, routes.lost, routes.begin, routes.end,
        network.segments.milliseconds.reshape(-1),
    )  # fmt: skip


@numba.njit(cache=True)
def _entries(  # type: ignore[no-untyped-def]
    start, first, edge, lost, begin, end, whole, wait_row, wait_bins, bin_ms, window_ms, windows,
):  # fmt: skip
    counts = np.zeros((len(whole), windows), np.uint16)
    for drive in range(len(start)):
        time = start[drive]
        for row in range(first[drive], first[drive + 1]):
            along = edge[row]
            counts[along, min(time // window_ms, windows - 1)] += 1
            time += _moving(whole, first, begin, end, drive, row, along)
            time += delay_at(wait_row, wait_bins, bin_ms, along, time) + lost[row]
    return counts


def entries(network: RoadNetwork, routes: Routes, start: Any, delays: Delays | None = None) -> Any:
    """How many cars enter each directed edge in each quarter of an hour: [edge, window]."""
    whole = network.segments.milliseconds.reshape(-1)
    delays = delays or Delays.none(len(whole))
    return _entries(
        start, routes.first, routes.edge, routes.lost, routes.begin, routes.end, whole,
        delays.row, delays.bins, delays.bin_ms, WINDOW_MS, WINDOWS,
    )  # fmt: skip


# --- all of them together -------------------------------------------------------------------------


@numba.njit(cache=True)
def _simulate(  # type: ignore[no-untyped-def]
    planned, car_next, person_next, first, edge, lost, begin, end, whole, headway, gate, gates,
    bin_ms, bins,
):  # fmt: skip
    """Cars leave the gated edges in the order in which they arrive at their ends.

    Time runs in seconds. Whoever reaches a gate within a second is served in a fixed order. Between
    gates nothing can happen, so a car is moved to its next gate at once.
    """
    drives = len(planned)
    seconds = 2 * 86_400
    head = np.full(seconds, np.int32(-1), np.int32)
    tail = np.full(seconds, np.int32(-1), np.int32)
    following = np.full(drives, np.int32(-1), np.int32)
    at = np.zeros(drives, np.int64)
    ready = np.zeros(drives, np.int64)
    start = planned.copy()
    arrival = np.zeros(drives, np.int64)
    missing = np.zeros(drives, np.int8)
    free = np.zeros(gates, np.float64)
    total = np.zeros((gates, bins), np.int64)
    count = np.zeros((gates, bins), np.int32)
    longest = np.int64(0)
    for drive in range(drives):
        if car_next[drive] >= 0:
            missing[car_next[drive]] += 1
        if person_next[drive] >= 0:
            missing[person_next[drive]] += 1

    stack = [np.int64(0) for _ in range(0)]

    def run(drive: Any, row: Any, time: Any) -> None:
        """Drive on to the next gate, or to the end and then on with whoever waited for this car."""
        while True:
            last = first[drive + 1] - 1
            stopped = False
            while row <= last:
                along = edge[row]
                time += _moving(whole, first, begin, end, drive, row, along)
                if row == last:
                    break
                if gate[along] >= 0:
                    at[drive], ready[drive] = row, time
                    second = min(time // 1000, seconds - 1)
                    following[drive] = -1
                    if head[second] < 0:
                        head[second] = drive
                    else:
                        following[tail[second]] = drive
                    tail[second] = drive
                    stopped = True
                    break
                time += lost[row]
                row += 1
            if not stopped:
                arrival[drive] = time
                for other in (car_next[drive], person_next[drive]):
                    if other >= 0:
                        start[other] = max(start[other], time)
                        missing[other] -= 1
                        if missing[other] == 0:
                            stack.append(np.int64(other))
            if not stack:
                return
            drive = stack.pop()
            row, time = first[drive], start[drive]

    waiting = missing.copy()
    for drive in range(drives):
        if waiting[drive] == 0:
            run(np.int64(drive), first[drive], start[drive])
    for second in range(seconds):
        while head[second] >= 0:
            car = np.int64(head[second])
            head[second] = following[car]
            row = at[car]
            place = gate[edge[row]]
            leaves = max(np.float64(ready[car]), free[place])
            free[place] = leaves + headway[place]
            time = np.int64(leaves)
            wait = time - ready[car]
            longest = max(longest, wait)
            index = min(ready[car] // bin_ms, bins - 1)
            total[place, index] += wait
            count[place, index] += 1
            run(car, row + 1, time + lost[row])
    return start, arrival, total, count, longest


@dataclass(frozen=True)
class Day:
    delays: Delays
    # Sum over all drives, as simulated.
    waited_h: float
    gates: int
    longest_s: float


def simulate(
    network: RoadNetwork,
    routes: Routes,
    links: Chain,
    planned: Any,
    cars_per_hour: Any,
    usual: Delays,
) -> Day:
    """One day in which everybody keeps to a route. `usual` only tells where queues are likely."""
    whole = network.segments.milliseconds.reshape(-1)
    start, _, _ = times(network, routes, links, planned, usual)
    most = entries(network, routes, start, usual).max(axis=1) * (HOUR_MS / WINDOW_MS)
    gated = np.flatnonzero((most > _BUSY * cars_per_hour) | (usual.row >= 0))
    gate = np.full(len(whole), -1, np.int32)
    gate[gated] = np.arange(len(gated))
    _, _, total, count, longest = _simulate(
        planned, links.car_next, links.person_next, routes.first, routes.edge, routes.lost,
        routes.begin, routes.end, whole, HOUR_MS / cars_per_hour[gated], gate, len(gated),
        BIN_MS, BINS,
    )  # fmt: skip
    mean = np.divide(total, count, out=np.zeros(total.shape), where=count > 0)
    mean = np.where(mean < _LEAST_MS, 0, np.minimum(np.round(mean / 100) * 100, _MOST_MS))
    mean = mean.astype(np.int32)
    kept = np.flatnonzero(mean.any(axis=1))
    row = np.full(len(whole), -1, np.int32)
    row[gated[kept]] = np.arange(len(kept))
    bins = mean[kept] if len(kept) else np.zeros((1, BINS), np.int32)
    return Day(
        Delays(row, bins, BIN_MS),
        round(float(total.sum()) / HOUR_MS, 1),
        len(gated),
        round(float(longest) / 1000, 1),
    )


def between(before: Delays, after: Delays) -> Delays:
    """What drivers expect: the mean of two days."""
    edges = np.flatnonzero((before.row >= 0) | (after.row >= 0))
    if not len(edges):
        return after
    row = np.full(len(after.row), -1, np.int32)
    row[edges] = np.arange(len(edges))
    bins = np.zeros((len(edges), BINS), np.int32)
    for part in (before, after):
        known = part.row[edges] >= 0
        if known.any():
            bins[known] += np.minimum(part.bins[part.row[edges[known]]], _WORST_MS) // 2
    return Delays(row, bins, BIN_MS)
