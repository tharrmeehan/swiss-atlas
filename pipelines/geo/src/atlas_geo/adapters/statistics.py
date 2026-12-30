"""Official aggregate statistics → plain tables. Suppressed cells stay visible as missing values."""

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pandas as pd

from atlas_geo.snapshots import AGE_NAMES, SIZE_NAMES, SUPPRESSED

AGE_BANDS = AGE_NAMES[1:]
HOUSEHOLD_SIZES = SIZE_NAMES[1:]
# Numbers the commuter matrix uses where it names no single commune.
OTHER_COMMUNES = 7777


def _read(path: Path) -> pd.DataFrame:
    """A suppressed cell becomes NaN. It is neither zero nor absent."""
    return pd.read_csv(path, na_values=[SUPPRESSED], keep_default_na=False)


@dataclass(frozen=True)
class Households:
    """Households by size and residents by age and size. Row = unit, NaN = suppressed."""

    units: list[str]
    total_households: Any  # [unit], published separately from the size classes
    households: Any  # [unit, size]
    residents: Any  # [unit]
    persons_by_age: Any  # [unit, age]
    persons_by_size: Any  # [unit, size]
    persons: Any  # [unit, age, size]


def households(households_path: Path, persons_path: Path) -> Households:
    count = _read(households_path).astype({"unit": str})
    persons = _read(persons_path).astype({"unit": str})
    units = count["unit"].tolist()
    ages = len(AGE_NAMES)
    if persons["unit"].tolist() != [unit for unit in units for _ in AGE_NAMES]:
        raise ValueError("the two household tables list different units")
    if persons["age"].tolist() != AGE_NAMES * len(units):
        raise ValueError("the table of residents lists other age classes")
    cube = persons[SIZE_NAMES].to_numpy(dtype=float).reshape(len(units), ages, len(SIZE_NAMES))
    return Households(
        units=units,
        total_households=count["total"].to_numpy(dtype=float),
        households=count[HOUSEHOLD_SIZES].to_numpy(dtype=float),
        residents=cube[:, 0, 0],
        persons_by_age=cube[:, 1:, 0],
        persons_by_size=cube[:, 0, 1:],
        persons=cube[:, 1:, 1:],
    )


def school_age_share(path: Path) -> dict[str, tuple[float, float]]:
    """Share of children aged 4 to 14, and of those aged 4 and 5, among all under 15, by canton."""
    table = _read(path).set_index("unit")
    total = table.sum(axis=1)
    school = table[[str(age) for age in range(4, 15)]].sum(axis=1) / total
    kindergarten = table[["4", "5"]].sum(axis=1) / total
    return {str(unit): (float(school[unit]), float(kindergarten[unit])) for unit in table.index}


def commune_changes(path: Path) -> dict[int, int]:
    table = _read(path)
    changes = dict(zip(table["from"].astype(int), table["to"].astype(int), strict=True))
    if len(changes) != len(table):
        raise ValueError("a commune was split; the older tables would need weights")
    return changes


def tertiary_jobs(path: Path) -> pd.DataFrame:
    """Jobs by commune: all, and in services. NaN = suppressed."""
    return _read(path)[["unit", "total", "tertiary"]]


def commuter_matrix(path: Path, year: str) -> pd.DataFrame:
    """Employees by commune of residence and work, as seen from the commune of residence.

    `work` is `OTHER_COMMUNES` where the publisher only gives a sum for the canton of work.
    """
    table = pd.read_csv(path, encoding="utf-8-sig")
    table = table[(table["REF_YEAR"] == int(year)) & (table["PERSPECTIVE"] == "R")]
    return pd.DataFrame(
        {
            "home": table["GEO_COMM_RESID"].astype(int),
            "work": table["GEO_COMM_WORK"].astype(int),
            "work_canton": table["GEO_CANT_WORK"].astype(int),
            "employees": table["VALUE"].astype(int),
        }
    ).reset_index(drop=True)


def commuters(path: Path) -> pd.DataFrame:
    """Survey totals by canton number. Row 0 is the whole country."""
    return _read(path).set_index("canton")


def employment(path: Path) -> pd.DataFrame:
    """Residents and employed residents by canton number and age class."""
    return _read(path).set_index(["canton", "age"])


def classes(path: Path) -> pd.DataFrame:
    return _read(path)


def car_drivers(path: Path) -> pd.DataFrame:
    """Drives and kilometres at the wheel per person and day, by margin and group."""
    table = pd.read_csv(path, dtype={"group": str}).set_index(["margin", "group"]).sort_index()
    return table.rename(columns={"drives_per_person": "drives", "km_per_person": "km"})


def private_cars(path: Path) -> pd.Series:
    return pd.read_csv(path).set_index("unit")["private"]


def commune_types(path: Path) -> pd.DataFrame:
    return pd.read_csv(path).set_index("unit")


def traffic_counts(path: Path) -> pd.DataFrame:
    return pd.read_csv(path, dtype={"road": str})
