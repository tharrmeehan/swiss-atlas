"""Published line colours: the national HRDF timetable, a regional GTFS feed and a community list.

Every adapter returns the colours exactly as published, together with whatever ties a record to the
timetable: journey ids for the two feeds, operator and network for the community list.
"""

import csv
import datetime as dt
import re
import zipfile
from collections import Counter, defaultdict
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path

import polars as pl

HEX = re.compile(r"#?([0-9a-fA-F]{6})")

# HRDF line properties: key, internal, short, long and region name, description, colour of the text,
# colour of the background, main line, notes.
_PROPERTIES = frozenset("KWNLRDFBHI")
# A journey, its Swiss Journey ID as a reference to a text, and its reference to a line. The
# reference to a text follows the columns for two stops and the days.
_JOURNEY = re.compile(rb"^\*(?:Z|I JY.{24}(\d{9})|L #(\d{7}))", re.MULTILINE)
_JOURNEY_ID = re.compile(rb"^(\d{9}) (ch:1:sjyid:\S+)", re.MULTILINE)
_CHUNK = 1 << 26

RECORDS = {
    "record": pl.String,
    "slnid": pl.String,
    "label": pl.String,
    "background": pl.String,
    "text": pl.String,
    "border": pl.String,
    "agency_id": pl.String,
    "network": pl.String,
}


@dataclass(frozen=True)
class LineColors:
    # `RECORDS`. Null means that the source says nothing.
    records: pl.DataFrame
    # journey_id, record
    links: pl.DataFrame
    first: dt.date | None = None
    last: dt.date | None = None
    # Published values that are no colours, and records that contradict themselves.
    rejected: Counter[str] = field(default_factory=Counter)


def rgb(text: str) -> str | None:
    """`"090 176 049"` → `"#5ab031"`. Anything but three numbers up to 255 gives `None`."""
    parts = text.split()
    if len(parts) != 3 or not all(re.fullmatch(r"\d{1,3}", part) for part in parts):
        return None
    channels = [int(part) for part in parts]
    return "#{:02x}{:02x}{:02x}".format(*channels) if max(channels) <= 255 else None


def hexadecimal(text: str) -> str | None:
    match = HEX.fullmatch(text.strip())
    return f"#{match[1].lower()}" if match else None


# --- HRDF -------------------------------------------------------------------------------------


def hrdf(archive: Path) -> LineColors:
    """Colours of `LINIE` and the journeys that refer to its lines.

    The file says `F` for the colour of a line and `B` for its background. In the published data
    `F` is always the colour of the text on `B`, so that is how both are read here.
    """
    with zipfile.ZipFile(archive) as bundle:
        records, rejected = hrdf_lines(bundle.read("LINIE").decode("utf-8"))
        first, last = (
            dt.datetime.strptime(line.strip(), "%d.%m.%Y").date()
            for line in bundle.read("ECKDATEN").decode("utf-8").splitlines()[:2]
        )
        ids = {
            number.decode(): journey.decode()
            for number, journey in _JOURNEY_ID.findall(bundle.read("INFOTEXT_DE"))
        }
        pairs = {
            (ids[number], line) for number, line in _references(bundle, "FPLAN") if number in ids
        }
    links = pl.DataFrame(
        sorted(pairs), schema={"journey_id": pl.String, "record": pl.String}, orient="row"
    )
    return LineColors(records, links, first, last, rejected)


def hrdf_lines(text: str) -> tuple[pl.DataFrame, Counter[str]]:
    """One record per line. Its properties are spread over several rows of the file."""
    lines: dict[str, dict[str, list[str]]] = defaultdict(lambda: defaultdict(list))
    for row in text.splitlines():
        if not row.strip():
            continue
        number, code, value = row[:7], row[8:9], row[10:].strip()
        if not re.fullmatch(r"\d{7}", number) or code not in _PROPERTIES:
            raise ValueError(f"unknown entry in LINIE: {row!r}")
        lines[number][code].append(value)

    rejected: Counter[str] = Counter()

    def color(properties: dict[str, list[str]], code: str) -> str | None:
        values = set(properties.get(code, []))
        if len(values) > 1:
            rejected["contradictory"] += 1
            return None
        found = rgb(values.pop()) if values else None
        if found is None and code in properties:
            rejected["invalid"] += 1
        return found

    records = []
    for number, properties in lines.items():
        background, foreground = color(properties, "B"), color(properties, "F")
        if background is None and foreground is not None:
            rejected["without_background"] += 1
        key = properties.get("K", [""])[0]
        records.append(
            {
                "record": number,
                "slnid": key if key.startswith("ch:1:slnid:") else None,
                "label": properties.get("N", [""])[0].removeprefix("T "),
                "background": background,
                "text": foreground if background else None,
            }
        )
    return pl.DataFrame(records, schema=RECORDS), rejected


def _references(bundle: zipfile.ZipFile, name: str) -> Iterator[tuple[str, str]]:
    """Number of the journey id and of the line, for every journey that refers to a line."""
    journey = ""
    pending: list[str] = []
    rest = b""
    with bundle.open(name) as file:
        while chunk := file.read(_CHUNK):
            chunk = rest + chunk
            # Only whole rows, because a match may not end in the middle of one.
            cut = chunk.rfind(b"\n") + 1
            rest = chunk[cut:]
            for match in _JOURNEY.finditer(chunk, 0, cut):
                if match[1]:
                    journey = match[1].decode()
                elif match[2]:
                    pending.append(match[2].decode())
                else:
                    yield from ((journey, line) for line in pending if journey)
                    journey, pending = "", []
        yield from ((journey, line) for line in pending if journey)


# --- GTFS -------------------------------------------------------------------------------------


def gtfs(archive: Path) -> LineColors:
    """Colours of the routes of a feed that repeats the national journey ids of its trips."""
    with zipfile.ZipFile(archive) as bundle:
        routes, trips, calendar = (
            pl.read_csv(bundle.read(name), infer_schema=False, empty_string_is_null=False)
            for name in ("routes.txt", "trips.txt", "calendar.txt")
        )
    rejected: Counter[str] = Counter()

    def color(text: str) -> str | None:
        found = hexadecimal(text)
        if text.strip() and found is None:
            rejected["invalid"] += 1
        return found

    records = []
    for route in routes.iter_rows(named=True):
        background, foreground = color(route["route_color"]), color(route["route_text_color"])
        records.append(
            {
                "record": route["route_id"],
                "label": route["route_short_name"],
                "background": background,
                "text": foreground if background else None,
            }
        )
    links = (
        trips.select(journey_id="original_trip_id", record="route_id")
        .filter(pl.col("journey_id") != "")
        .unique()
        .sort("journey_id", "record")
    )
    days = [dt.datetime.strptime(day, "%Y%m%d").date() for day in calendar["end_date"].unique()]
    starts = [dt.datetime.strptime(day, "%Y%m%d").date() for day in calendar["start_date"].unique()]
    return LineColors(
        pl.DataFrame(records, schema=RECORDS), links, min(starts), max(days), rejected
    )


# --- community --------------------------------------------------------------------------------


def community(path: Path) -> LineColors:
    """Rows of the Träwelling list. The same row twice is one record."""
    rejected: Counter[str] = Counter()
    records: dict[tuple[str, ...], dict[str, str | None]] = {}
    with path.open(encoding="utf-8", newline="") as file:
        for row in csv.DictReader(file):
            background = hexadecimal(row["backgroundColor"])
            if background is None:
                rejected["invalid"] += 1
                continue
            name = f"{row['shortOperatorName']}/{row['lineName']}"
            record = {
                "record": name,
                "label": row["lineName"],
                "background": background,
                "text": hexadecimal(row["textColor"]),
                "border": hexadecimal(row["borderColor"]),
                "agency_id": row["GTFSAgencyID"],
                "network": row["shortOperatorName"],
            }
            key = tuple(str(value) for value in record.values())
            if key in records:
                rejected["repeated"] += 1
            records[key] = record
    return LineColors(
        pl.DataFrame(list(records.values()), schema=RECORDS),
        pl.DataFrame(schema={"journey_id": pl.String, "record": pl.String}),
        rejected=rejected,
    )
