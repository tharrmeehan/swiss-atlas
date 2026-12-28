"""Writes small invented GTFS feeds. Nothing here is a real timetable."""

import zipfile
from pathlib import Path

from atlas_geo.report import Report
from atlas_geo.transit import gtfs

STOPS = """stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station,platform_code,didok
A,Adorf,47.0,8.0,,,1,8500001
B,Beheim,47.0,8.1,,,2,8500002
C,Cestadt,47.0,8.2,,,,8500003
X,Xhausen,48.5,9.0,,,,8000001
Y,Ystadt,48.5,9.1,,,,8000002
"""
ROUTES = """route_id,agency_id,route_short_name,route_long_name,route_desc,route_type
R,1,S1,,S,109
T,1,7,,B,700
Q,1,9,,RUB,715
"""


def write(folder: Path, **tables: str) -> Path:
    """A feed valid from Monday 4 to Sunday 17 January 2027. Pass a table to replace it."""
    content = {
        "agency": "agency_id,agency_name,agency_timezone\n1,Testbahn,Europe/Berlin\n",
        "feed_info": "feed_start_date,feed_end_date,feed_version\n20270104,20270117,test\n",
        "stops": STOPS,
        "routes": ROUTES,
        "calendar": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,"
        "start_date,end_date\nW,1,1,1,1,1,0,0,20270104,20270117\n"
        "S,0,0,0,0,0,1,1,20270104,20270117\nD,1,1,1,1,1,1,1,20270104,20270117\n",
        "calendar_dates": "service_id,date,exception_type\n",
        "trips": "route_id,service_id,trip_id,trip_headsign,trip_short_name\n",
        "stop_times": "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n",
    } | tables
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / "feed.zip"
    with zipfile.ZipFile(path, "w") as bundle:
        for name, text in content.items():
            bundle.writestr(f"{name}.txt", text)
    return path


def trips(*rows: str) -> str:
    return "\n".join(["route_id,service_id,trip_id,trip_headsign,trip_short_name", *rows, ""])


def times(*rows: str) -> str:
    return "\n".join(["trip_id,arrival_time,departure_time,stop_id,stop_sequence", *rows, ""])


def load(folder: Path, **tables: str) -> tuple[gtfs.Feed, Report]:
    report = Report()
    unpacked = gtfs.unpack(write(folder, **tables), folder)
    return gtfs.load(unpacked, report), report
