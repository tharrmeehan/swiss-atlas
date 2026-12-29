"""Cuts the vendored tables of the Federal Statistical Office from their official files.

The publisher's interfaces return live results and its workbooks carry layout, so each table is kept
as a small CSV with the figures the population model reads. Nothing is estimated here: a cell the
publisher suppresses becomes `q`, never zero, and the code stops when a layout changes.
"""

# ruff: noqa: RUF001 (labels are quoted as the publisher writes them)

import csv
import io
import json
from collections.abc import Callable, Iterable
from pathlib import Path
from typing import Any

import httpx
import openpyxl

from atlas_geo import paths, sources

ASSET = "https://dam-api.bfs.admin.ch/hub/api/dam/assets/{}/master"
SDMX = "https://disseminate.stats.swiss/rest/data/CH1.STATPOP,{}/{}"
PXWEB = "https://www.pxweb.bfs.admin.ch/api/v1/de/{0}/{0}.px"
DIRECTORY = "https://www.agvchapp.bfs.admin.ch/api/communes/correspondances"
YEAR = "2024"

SUPPRESSED = "q"
SIZES = ["_T", "1", "2", "3", "4", "5", "60"]
SIZE_NAMES = ["total", "1", "2", "3", "4", "5", "6+"]
AGES = [
    "_T",
    "Y0T14",
    "Y15T24",
    "Y25T34",
    "Y35T44",
    "Y45T54",
    "Y55T64",
    "Y65T74",
    "Y75T84",
    "Y_GE85",
]
AGE_NAMES = ["total", "0-14", "15-24", "25-34", "35-44", "45-54", "55-64", "65-74", "75-84", "85+"]
SURVEY_PURPOSES = ["all", "work", "education", "errand", "leisure", "business", "escort", "other"]
CANTONS = 26

Row = list[Any]
Table = tuple[list[str], list[Row]]


def make() -> None:
    with httpx.Client(timeout=300, follow_redirects=True) as client:
        for name, cut in TABLES.items():
            header, rows = cut(client)
            target = paths.SNAPSHOTS / name
            with target.open("w", encoding="utf-8", newline="") as handle:
                writer = csv.writer(handle, lineterminator="\n")
                writer.writerow(header)
                writer.writerows(rows)
            size, digest = target.stat().st_size, sources.sha256(target)
            print(f"{name:<44} {len(rows):>6} rows {size:>8} bytes  {digest}")


# --- population register ----------------------------------------------------------------------


def _sdmx(client: httpx.Client, flow: str, key: str) -> list[dict[str, str]]:
    response = client.get(
        SDMX.format(flow, key),
        params={
            "startPeriod": YEAR,
            "endPeriod": YEAR,
            "dimensionAtObservation": "AllDimensions",
        },
        headers={"Accept": "application/vnd.sdmx.data+csv; charset=utf-8; labels=id"},
    )
    response.raise_for_status()
    return list(csv.DictReader(io.StringIO(response.text)))


def _cell(row: dict[str, str]) -> str:
    match row["OBS_STATUS"]:
        case "A":
            return str(int(row["OBS_VALUE"]))
        case "Q":
            return SUPPRESSED
        case status:
            raise sources.SourceError(f"unknown observation status {status} in {row}")


def _unit_order(unit: str) -> tuple[int, int, str]:
    """Country, cantons, then communes by number."""
    if unit == "8100":
        return (0, 0, unit)
    return (2, int(unit), unit) if unit.isdigit() else (1, 0, unit)


def _units(rows: Iterable[dict[str, str]]) -> list[str]:
    """Districts are dropped: they start with `B_`."""
    units = {row["GEO_UNIT"] for row in rows}
    return sorted((unit for unit in units if not unit.startswith("B_")), key=_unit_order)


def _households(client: httpx.Client) -> Table:
    rows = _sdmx(client, "DF_STATPOP_PHH,1.1.0", "..A")
    cells = {
        (row["GEO_UNIT"], row["HH_SIZE"]): _cell(row) for row in rows if row["HH_SIZE"] != "_M"
    }
    return (
        ["unit", *SIZE_NAMES],
        [[unit, *(cells[unit, size] for size in SIZES)] for unit in _units(rows)],
    )


def _persons(client: httpx.Client) -> Table:
    rows = _sdmx(client, "DF_STATPOP_PERSPHH,1.1.0", "._T...A")
    cells = {(row["GEO_UNIT"], row["AGE_GROUP"], row["HH_SIZE"]): _cell(row) for row in rows}
    return (
        ["unit", "age", *SIZE_NAMES],
        [
            [unit, name, *(cells[unit, age, size] for size in SIZES)]
            for unit in _units(rows)
            for age, name in zip(AGES, AGE_NAMES, strict=True)
        ],
    )


def _pxweb(client: httpx.Client, table: str, wanted: dict[str, list[str]]) -> dict[str, Any]:
    url = PXWEB.format(table)
    query = [
        {"code": code, "selection": {"filter": "item", "values": values}}
        for code, values in wanted.items()
    ]
    response = client.post(url, json={"query": query, "response": {"format": "json"}})
    response.raise_for_status()
    document: dict[str, Any] = json.loads(response.content.decode("utf-8-sig"))
    return document


def _children(client: httpx.Client) -> Table:
    """Children by single year of age, to know how many of those under 15 are of school age."""
    meta = client.get(PXWEB.format("px-x-0102010000_101")).json()["variables"]
    place = next(variable for variable in meta if len(variable["values"]) > 2000)
    cantons = [code for code in place["values"] if code.isalpha()]
    names = {variable["text"]: variable["code"] for variable in meta}
    years = [str(age) for age in range(15)]
    document = _pxweb(
        client,
        "px-x-0102010000_101",
        {
            names["Jahr"]: [YEAR],
            place["code"]: ["8100", *cantons],
            names["Bevölkerungstyp"]: ["1"],
            names["Staatsangehörigkeit (Kategorie)"]: ["-99999"],
            names["Geschlecht"]: ["-99999"],
            names["Alter"]: years,
        },
    )
    cells: dict[tuple[str, str], str] = {}
    for entry in document["data"]:
        unit = next(key for key in entry["key"] if key == "8100" or key.isalpha())
        cells[unit, entry["key"][-1]] = entry["values"][0]
    units = sorted({unit for unit, _ in cells}, key=_unit_order)
    if len(units) != CANTONS + 1:
        raise sources.SourceError(f"expected 26 cantons and the country, got {units}")
    return ["unit", *years], [[unit, *(int(cells[unit, age]) for age in years)] for unit in units]


def _jobs(client: httpx.Client) -> Table:
    """Employment, counted at the workplace and including cross-border commuters."""
    table = "px-x-0602010000_102"
    meta = client.get(PXWEB.format(table)).json()["variables"]
    codes = {variable["code"]: variable["values"] for variable in meta}
    year, _, sector, unit = codes
    if codes[sector] != ["999", "1", "2", "3"]:
        raise sources.SourceError(f"unexpected economic sectors {codes[sector]}")
    document = _pxweb(client, table, {year: [YEAR], unit: ["2"]})
    cells = {(entry["key"][1], entry["key"][2]): entry["values"][0] for entry in document["data"]}
    communes = sorted({int(commune) for commune, _ in cells} - {99999})
    return (
        ["unit", "total", "primary", "secondary", "tertiary"],
        [
            [commune, *(_published(cells[str(commune), code]) for code in codes[sector])]
            for commune in communes
        ],
    )


def _published(value: str) -> str:
    return SUPPRESSED if value == "X" else str(int(value))


def _mutations(client: httpx.Client) -> Table:
    """Communes that got another number between the commuter matrix and the atlas edition."""
    response = client.get(
        DIRECTORY,
        params={
            "includeUnmodified": "false",
            "includeTerritoryExchange": "false",
            "startPeriod": "18-10-2020",
            "endPeriod": "01-01-2026",
        },
    )
    response.raise_for_status()
    rows = csv.DictReader(io.StringIO(response.text.lstrip("\ufeff")))
    columns = ["InitialCode", "InitialName", "TerminalCode", "TerminalName"]
    return (
        ["from", "from_name", "to", "to_name"],
        sorted(([row[column] for column in columns] for row in rows), key=lambda r: int(r[0])),
    )


# --- structural survey ------------------------------------------------------------------------


def _workbook(client: httpx.Client, asset: int) -> Any:
    response = client.get(ASSET.format(asset))
    response.raise_for_status()
    return openpyxl.load_workbook(io.BytesIO(response.content), data_only=True, read_only=False)


def _commuters(client: httpx.Client) -> Table:
    sheet = _workbook(client, 36351620)[YEAR]
    rows = [row for row in sheet.iter_rows(values_only=True) if isinstance(row[1], int | float)]
    if len(rows) != CANTONS + 1 or rows[0][0] != "Total" or rows[1][0] != "Zürich":
        raise sources.SourceError("the commuter table changed its layout")
    columns = {
        "persons_15_plus": 1,
        "employed": 3,
        "employed_not_commuting": 5,
        "work_commuters": 7,
        "education_commuters": 9,
        "commuters": 11,
        "work_known_route": 13,
        "work_within_canton": 15,
        "work_to_other_cantons": 17,
        "work_from_other_cantons": 19,
        "education_known_route": 25,
        "education_within_canton": 27,
        "education_to_other_cantons": 29,
        "education_from_other_cantons": 31,
    }
    return (
        ["canton", *columns],
        # The country comes first, then the cantons in official order, so 0 stands for the country.
        [
            [canton, *(_count(row[index]) for index in columns.values())]
            for canton, row in enumerate(rows)
        ],
    )


def _count(value: float | str) -> int | str:
    """A star marks a figure that is not given."""
    return SUPPRESSED if value == "*" else round(float(value))


def _employment(client: httpx.Client) -> Table:
    book = _workbook(client, 36347233)
    if len(book.sheetnames) != CANTONS + 1:
        raise sources.SourceError("the labour status workbook changed its layout")
    ages = {"15-24": "15-24", "25-44": "25-44", "45-64": "45-64", "65 und älter": "65+"}
    result: list[Row] = []
    for canton, name in enumerate(book.sheetnames[1:], start=1):
        found = 0
        for row in book[name].iter_rows(values_only=True):
            values = [value for value in row if value is not None]
            position = next((i for i, v in enumerate(values[:3]) if v in ages), None)
            if position is None:
                continue
            total, _, _, _, employed = values[position + 1 : position + 6]
            result.append([canton, ages[values[position]], round(total), round(employed)])
            found += 1
        if found != len(ages):
            raise sources.SourceError(f"sheet {name} has {found} age groups")
    return ["canton", "age", "persons", "employed"], result


def _commute_length(client: httpx.Client) -> Table:
    sheet = _workbook(client, 36351624).worksheets[0]
    rows = list(sheet.iter_rows(values_only=True))
    first = max(index for index, value in enumerate(rows[2]) if value is not None)
    if str(rows[2][first]) != YEAR:
        raise sources.SourceError(f"latest commuting year is {rows[2][first]}, expected {YEAR}")
    classes = {
        "0 – 1 km": ("distance", "0-1"),
        "1.1 – 5 km": ("distance", "1-5"),
        "5.1 – 10 km": ("distance", "5-10"),
        "10.1 – 50 km": ("distance", "10-50"),
        "Mehr als 50 km": ("distance", "50+"),
        "0 – 15 Min.": ("time", "0-15"),
        "16 – 30 Min.": ("time", "16-30"),
        "31 – 45 Min.": ("time", "31-45"),
        "46 – 60 Min.": ("time", "46-60"),
        "Mehr als 60 Min.": ("time", "60+"),
    }
    result: list[Row] = []
    for row in rows:
        label = str(row[0] or "").strip()
        if label in classes:
            result.append([*classes[label], round(row[first + 2], 2)])
        elif label.startswith("Durchschnittliche Länge"):
            result.append(["distance", "mean", round(row[first], 2)])
        elif label.startswith("Durchschnittlicher Zeitbedarf"):
            result.append(["time", "mean", round(row[first], 2)])
    if len(result) != len(classes) + 2:
        raise sources.SourceError("the table of commuting distances changed its layout")
    return ["measure", "class", "value"], result


# --- mobility survey --------------------------------------------------------------------------


def _hours(sheet: Any) -> list[tuple[Any, ...]]:
    rows = [r for r in sheet.iter_rows(values_only=True) if str(r[0] or "").endswith("Uhr")]
    if len(rows) != 24 or not str(rows[0][0]).startswith("0"):
        raise sources.SourceError("a table of the mobility survey changed its layout")
    return rows


def _hourly_purposes(client: httpx.Client) -> Table:
    sheet = _workbook(client, 24267608)["alle Verkehrsmittel"]
    purposes = ["all", "work", "education", "errand", "leisure", "other"]
    return (
        ["hour", *purposes],
        [
            [hour, *(round(row[1 + 2 * i], 4) for i in range(len(purposes)))]
            for hour, row in enumerate(_hours(sheet))
        ],
    )


def _hourly_weekdays(client: httpx.Client) -> Table:
    sheet = _workbook(client, 24267486).worksheets[0]
    days = ["all_days", "monday_to_friday", "saturday", "sunday"]
    return (
        ["hour", *days],
        [
            [hour, *(round(row[1 + 2 * i], 4) for i in range(len(days)))]
            for hour, row in enumerate(_hours(sheet))
        ],
    )


def _weekday_trips(client: httpx.Client) -> Table:
    book = _workbook(client, 24267610)
    measures = {
        "Tagesdistanz": "km_per_person",
        "Tagesunterwegszeit": "minutes_per_person",
        "Anzahl Wege": "trips_per_person",
    }
    values: list[list[float]] = []
    for name in measures:
        row = next(
            r for r in book[name].iter_rows(values_only=True) if r[0] == "Montag bis Freitag"
        )
        values.append([row[1 + 2 * i] for i in range(len(SURVEY_PURPOSES))])
    return (
        ["purpose", *measures.values()],
        [
            [purpose, *(round(column[i], 4) for column in values)]
            for i, purpose in enumerate(SURVEY_PURPOSES)
        ],
    )


def _education_trips(client: httpx.Client) -> Table:
    ages = {
        "6-12 Jahre": "6-12",
        "13-15 Jahre": "13-15",
        "16-20 Jahre": "16-20",
        "21 Jahre und mehr": "21+",
    }
    rows = _workbook(client, 24267753)["pro Weg"].iter_rows(values_only=True)
    result: list[Row] = [
        [ages[row[0]], round(row[1], 2), round(row[3], 2)] for row in rows if row[0] in ages
    ]
    if len(result) != len(ages):
        raise sources.SourceError("the table of education trips changed its layout")
    return ["age", "km_per_trip", "minutes_per_trip"], result


def _mobile_persons(client: httpx.Client) -> Table:
    ages = {
        "25-34 Jahre": "25-34",
        "35-44 Jahre": "35-44",
        "45-54 Jahre": "45-54",
        "55-64 Jahre": "55-64",
        "65-69 Jahre": "65-69",
        "70-74 Jahre": "70-74",
        "75-79 Jahre": "75-79",
        "80 Jahre und mehr": "80+",
    }
    result: list[Row] = []
    for row in _workbook(client, 24267764)["Mobile Personen"].iter_rows(values_only=True):
        if row[0] in ages:
            result.append([ages[row[0]], round(row[5], 2)])
    weekday = _workbook(client, 24267482).worksheets[0]
    value = next(r for r in weekday.iter_rows(values_only=True) if r[0] == "Montag bis Freitag")
    result.append(["monday_to_friday", round(value[1], 2)])
    if len(result) != len(ages) + 1:
        raise sources.SourceError("the table of mobile persons changed its layout")
    return ["group", "share"], result


TABLES: dict[str, Callable[[httpx.Client], Table]] = {
    "bfs-households-2024.csv": _households,
    "bfs-persons-in-households-2024.csv": _persons,
    "bfs-children-2024.csv": _children,
    "bfs-jobs-2024.csv": _jobs,
    "bfs-commune-changes-2020-2026.csv": _mutations,
    "bfs-commuters-2024.csv": _commuters,
    "bfs-employment-2024.csv": _employment,
    "bfs-commute-length-2024.csv": _commute_length,
    "mzmv-hourly-purposes-2021.csv": _hourly_purposes,
    "mzmv-hourly-weekdays-2021.csv": _hourly_weekdays,
    "mzmv-weekday-trips-2021.csv": _weekday_trips,
    "mzmv-mobile-persons-2021.csv": _mobile_persons,
    "mzmv-education-trips-2021.csv": _education_trips,
}


def path_of(name: str) -> Path:
    return paths.SNAPSHOTS / name
