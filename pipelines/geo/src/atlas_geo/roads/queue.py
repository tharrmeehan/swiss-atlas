"""An illustration of waiting at a bottleneck: cars leave a road one at a time, in order of arrival.

A point queue. Cars wait at the end of the road without taking up room, so nothing is said about the
length of a queue, and no road behind it fills up.
"""

from dataclasses import dataclass
from heapq import heapify, heappop, heappush
from typing import Any

import numpy as np

HOUR_MS = 3_600_000


@dataclass(frozen=True)
class Run:
    """The same journeys with waiting. Times are milliseconds since midnight."""

    departure: Any
    arrival: Any
    # Additional waiting at the end of single edges: journey, position in its route, milliseconds.
    journey: Any
    ordinal: Any
    ready: Any
    delay: Any
    # Edge of each entry above.
    edge: Any


def simulate(
    first: Any,
    edge: Any,
    duration: Any,
    planned_departure: Any,
    car: Any,
    constrained: Any,
    vehicles_per_hour: float,
) -> Run:
    """Journeys own the rows first[j]:first[j + 1] of `edge` and `duration`, turns included.

    Journeys of one car follow each other in order of their planned departure. A car that comes back
    late leaves late again; it never leaves before the plan. Only the end of a constrained edge has
    a limit, so a journey that ends on such an edge never reaches it.
    """
    if not vehicles_per_hour > 0:
        raise ValueError(f"a capacity of {vehicles_per_hour} vehicles per hour lets nobody pass")
    headway = round(HOUR_MS / vehicles_per_hour)
    count = len(first) - 1
    departure = np.array(planned_departure, dtype=np.int64)
    arrival = np.zeros(count, dtype=np.int64)
    limited = np.isin(edge, constrained)
    after = np.full(count, -1)
    last_of: dict[int, int] = {}
    for journey in np.lexsort((np.arange(count), planned_departure)).tolist():
        before = last_of.get(int(car[journey]))
        if before is not None:
            after[before] = journey
        last_of[int(car[journey])] = journey
    starts = np.ones(count, dtype=np.bool_)
    starts[after[after >= 0]] = False

    # Cars about to leave a constrained edge: when they could, then who they are.
    events: list[tuple[int, int, int]] = []

    def advance(journey: int, row: int, time: int) -> None:
        """Drive on from the start of a row to the next outlet, or to the end and the next trip."""
        while True:
            end = int(first[journey + 1])
            while row < end:
                time += int(duration[row])
                if limited[row] and row + 1 < end:
                    heappush(events, (time, journey, row - int(first[journey])))
                    return
                row += 1
            arrival[journey] = time
            following = int(after[journey])
            if following < 0:
                return
            departure[following] = max(int(departure[following]), time)
            journey, row, time = following, int(first[following]), int(departure[following])

    for journey in np.flatnonzero(starts):
        advance(int(journey), int(first[journey]), int(departure[journey]))
    heapify(events)
    free: dict[int, int] = {}
    passed: list[tuple[int, int, int, int, int]] = []
    while events:
        ready, journey, ordinal = heappop(events)
        row = int(first[journey]) + ordinal
        outlet = int(edge[row])
        leaves = max(ready, free.get(outlet, ready))
        free[outlet] = leaves + headway
        passed.append((journey, ordinal, ready, leaves - ready, outlet))
        advance(journey, row + 1, leaves)
    table = np.array(sorted(passed), dtype=np.int64).reshape(-1, 5)
    return Run(departure, arrival, table[:, 0], table[:, 1], table[:, 2], table[:, 3], table[:, 4])


def most_waiting(run: Run) -> int:
    """Largest number of cars that wait at one outlet at the same time."""
    most = 0
    for outlet in np.unique(run.edge):
        rows = (run.edge == outlet) & (run.delay > 0)
        times = np.r_[run.ready[rows], run.ready[rows] + run.delay[rows]]
        steps = np.r_[np.ones(rows.sum(), np.int64), -np.ones(rows.sum(), np.int64)]
        # Whoever leaves at an instant is no longer waiting at it.
        order = np.lexsort((steps, times))
        most = max(most, int(np.cumsum(steps[order]).max(initial=0)))
    return most
