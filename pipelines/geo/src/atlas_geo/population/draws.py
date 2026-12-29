"""Random numbers that depend only on the seed, the step and the thing they are drawn for.

There is no generator with a state: the draw for a household is the same whether one canton or the
whole country is built, and in whichever order.
"""

import hashlib
from typing import Any

import numpy as np

_GOLDEN = np.uint64(0x9E3779B97F4A7C15)
_M1 = np.uint64(0xBF58476D1CE4E5B9)
_M2 = np.uint64(0x94D049BB133111EB)


def _mix(value: Any) -> Any:
    """The finaliser of SplitMix64."""
    with np.errstate(over="ignore"):
        value = (value ^ (value >> np.uint64(30))) * _M1
        value = (value ^ (value >> np.uint64(27))) * _M2
        return value ^ (value >> np.uint64(31))


def uniform(seed: int, step: str, *keys: Any) -> Any:
    """One number in [0, 1) per row of `keys`, which are equally long arrays of whole numbers."""
    digest = hashlib.sha256(f"{seed}/{step}".encode()).digest()
    state = np.uint64(int.from_bytes(digest[:8], "little"))
    with np.errstate(over="ignore"):
        for key in keys:
            state = _mix((state ^ np.asarray(key).astype(np.uint64)) + _GOLDEN)
    return (state >> np.uint64(11)) * 2.0**-53


def stratified(draw: Any, group: Any, weight: Any) -> Any:
    """Turn independent draws into positions that are spread evenly within each group.

    Members of a group are put in random order and lined up by weight. Cutting the line at the
    wanted shares then gives parts whose weights are right, up to the weight of one member.
    """
    if not len(draw):
        return np.empty(0)
    order = np.lexsort((draw, group))
    sorted_group, sorted_weight = np.asarray(group)[order], np.asarray(weight, dtype=float)[order]
    line = np.cumsum(sorted_weight)
    first = np.r_[True, sorted_group[1:] != sorted_group[:-1]]
    start = (line - sorted_weight)[first][np.cumsum(first) - 1]
    total = np.add.reduceat(sorted_weight, np.flatnonzero(first))[np.cumsum(first) - 1]
    result = np.empty(len(order))
    result[order] = np.clip((line - start - sorted_weight / 2) / total, 0, np.nextafter(1, 0))
    return result


def rounded(expected: Any, draw: float) -> Any:
    """Whole numbers with the same sum as `expected`, each within one of its value.

    Over many draws every entry has the right average, so rounding favours no category.
    """
    edges = np.r_[0.0, np.cumsum(expected)]
    edges[-1] = round(edges[-1])
    return np.diff(np.floor(edges + draw)).astype(int)
