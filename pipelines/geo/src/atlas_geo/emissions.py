"""Emission factors for scheduled transport, made from published totals.

No factor is typed in here. The Federal Office of Transport publishes the emissions and the
passenger kilometres of the same year side by side, and a factor is one divided by the other.
"""

import csv
from pathlib import Path

from atlas_geo.contracts import (
    EmissionBoundary,
    EmissionFactor,
    EmissionRegister,
    FactorInput,
    Source,
    TransitMode,
)

ENERGY = "bav.public-transport-energy"
YEAR = 2024
# Name in the source by mode of the timetable. Only modes the analysis can use are listed.
MODES: dict[TransitMode, str] = {"rail": "Eisenbahn"}
GRAMS_PER_MEGATONNE = 1e12
MILLION = 1e6

BOUNDARY = EmissionBoundary(
    id="operation-well-to-wheel",
    label="Allocated operational travel emissions, well-to-wheel",
    includes=["Running the trains", "Producing their electricity and fuel"],
    excludes=[
        "Building, maintaining and scrapping vehicles, tracks and stations",
        "Ways to and from the station, which have no checked route",
    ],
)


def register(source: Source, table: Path) -> EmissionRegister:
    with table.open(encoding="utf-8", newline="") as handle:
        rows = {
            (row["measure"], row["mode"], int(row["year"])): row for row in csv.DictReader(handle)
        }
    return EmissionRegister(
        schema_version="1.0",
        boundary=BOUNDARY,
        factors=[
            _factor(source, mode, rows["emissions", name, YEAR], rows["passenger_km", name, YEAR])
            for mode, name in MODES.items()
        ],
    )


def _factor(
    source: Source, mode: TransitMode, emissions: dict[str, str], travel: dict[str, str]
) -> EmissionFactor:
    if emissions["unit"] != "Mt CO2e" or travel["unit"] != "million pkm":
        raise ValueError(f"unexpected units for {mode}: {emissions['unit']}, {travel['unit']}")
    megatonnes, kilometres = float(emissions["value"]), float(travel["value"])
    if megatonnes <= 0 or kilometres <= 0:
        raise ValueError(f"no emissions or passenger kilometres for {mode}")
    return EmissionFactor(
        id=f"bav-{mode}-{YEAR}",
        dataset_id=source.id,
        dataset_version=source.version,
        publisher=source.publisher,
        source_url=source.landing_page,
        license=source.license,
        license_url=source.license_url,
        geography="Switzerland, all licensed railways",
        reference_year=YEAR,
        mode=mode,
        vehicle_class="Average of all passenger trains, without rack railways",
        basis="passenger_km",
        grams_per_km=float(f"{megatonnes * GRAMS_PER_MEGATONNE / (kilometres * MILLION):.6g}"),
        unit="g CO₂e per passenger-km",
        boundary=BOUNDARY.id,
        gases="CO₂ equivalent, as published",
        occupancy="Contained: divided by the kilometres passengers really travelled in the year",
        classification="derived",
        inputs=[
            FactorInput(
                label="Greenhouse gas emissions of passenger rail",
                record=f"Sheet 1, cell {emissions['cell']}",
                value=megatonnes,
                unit=emissions["unit"],
            ),
            FactorInput(
                label="Passenger kilometres by rail",
                record=f"Sheet 1, cell {travel['cell']}",
                value=kilometres,
                unit=travel["unit"],
            ),
        ],
        transformation="Emissions divided by passenger kilometres of the same table and year",
        limitations=[
            "One average for all trains. It cannot tell a long-distance train from an S-Bahn.",
            "The emissions are published with three digits, which leaves about 0.2 percent open.",
            "An average share of a year. It does not say what one more or one less passenger, "
            "or one canceled train, changes.",
        ],
    )
