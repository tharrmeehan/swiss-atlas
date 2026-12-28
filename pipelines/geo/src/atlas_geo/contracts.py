"""Versioned contracts shared with the web app.

The web app validates the same shapes with Zod (`apps/web/src/domain/contracts.ts`). Tests on both
sides parse the committed national artifacts, so a drift fails CI.
"""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

Classification = Literal["official", "community", "derived", "synthetic"]
EntityKind = Literal["country", "canton", "municipality", "station", "waterbody", "road"]

Position = tuple[float, float]
BBox = tuple[float, float, float, float]


class Contract(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel, populate_by_name=True, extra="forbid", frozen=True
    )


class Source(Contract):
    """One pinned input. `sha256` identifies the exact snapshot the release was built from."""

    id: str
    title: str
    publisher: str
    landing_page: str
    kind: Literal["download", "vendored"]
    url: str
    path: str
    member: str | None
    rolling: bool
    version: str
    reference_date: str
    crs: str | None
    classification: Classification
    license: str
    license_url: str
    attribution: str
    redistribution: Literal["permitted", "restricted"]
    coverage: str
    limitations: list[str]
    size_bytes: int
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    retrieved_at: str


class SourceManifest(Contract):
    schema_version: Literal["1.0"]
    sources: list[Source]


class PassengerCount(Contract):
    per_day: int
    year: int


class Entity(Contract):
    """A searchable, selectable place. Unknown values are omitted, never set to zero."""

    id: str
    kind: EntityKind
    name: str
    aliases: list[str] = []
    parent_id: str | None = None
    official_code: str | None = None
    dataset_id: str
    source_feature_id: str | None = None
    classification: Classification = "official"
    bbox: BBox
    center: Position

    abbreviation: str | None = None
    population: int | None = None
    area_km2: float | None = None
    lake_area_km2: float | None = None
    density_per_km2: float | None = None
    municipality_count: int | None = None
    modes: list[str] | None = None
    operator: str | None = None
    passengers: PassengerCount | None = None
    road_class: str | None = None
    length_km: float | None = None


class EntityIndex(Contract):
    schema_version: Literal["1.0"]
    entities: list[Entity]


class Artifact(Contract):
    path: str
    format: Literal["pmtiles", "json", "geojson", "timetable"]
    size_bytes: int
    sha256: str


class LayerInfo(Contract):
    """One source layer inside a tile archive, with how it was made."""

    id: str
    tileset: str
    geometry: Literal["polygon", "line", "point"]
    feature_count: int
    dataset_ids: list[str]
    min_zoom: int
    max_zoom: int
    transformations: list[str]


class DatasetManifest(Contract):
    id: str
    title: str
    publisher: str
    source_url: str
    license: str
    license_url: str
    attribution: str
    classification: Classification
    version: str
    reference_date: str
    retrieved_at: str
    source_crs: str | None
    coverage: str
    limitations: list[str]
    sha256: str


class Catalog(Contract):
    schema_version: Literal["1.0"]
    profile: Literal["switzerland", "fixture"]
    bounds: BBox
    population_date: str
    datasets: list[DatasetManifest]
    layers: list[LayerInfo]
    artifacts: list[Artifact]


TransitMode = Literal["rail", "tram", "bus", "ferry", "cableway"]


class DailyTrips(Contract):
    """Scheduled trips per service day, one number per day from `TransitManifest.first_date`.

    Every scheduled trip falls into exactly one of these groups.
    """

    complete: list[int]
    partial: list[int]
    unmapped: list[int]
    on_request: list[int]


class TransitModeInfo(Contract):
    mode: TransitMode
    path: str
    trips: int
    patterns: int
    legs: int
    # Consecutive stop pairs with both ends in Switzerland, and how many of them have a path.
    stop_pairs: int
    stop_pairs_with_path: int
    # Trips in the feed that only promise an interval, so no departure can be shown.
    headway_trips_excluded: int
    path_dataset_ids: list[str]
    path_method: str
    daily: DailyTrips


class TransitManifest(Contract):
    schema_version: Literal["1.0"]
    dataset_id: str
    feed_version: str
    timezone: str
    first_date: str
    last_date: str
    # Latest service minute of any trip. Tells how many earlier service days can still be running.
    latest_minute: int
    modes: list[TransitModeInfo]
