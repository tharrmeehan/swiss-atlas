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
    format: Literal["pmtiles", "json", "geojson", "columns"]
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


ColorAuthority = Literal["official", "community"]
# Through a journey that both files list under the same id, or through operator, label and region.
ColorMatch = Literal["journey", "operator_line"]
# No source has a colour for the line, a source could mean several lines, or two sources of equal
# standing disagree.
ColorGap = Literal["not_published", "ambiguous", "conflict"]


class LineColor(Contract):
    """Colours exactly as published. What the app draws may add an outline, never another colour."""

    background: str = Field(pattern=r"^#[0-9a-f]{6}$")
    text: str | None = Field(default=None, pattern=r"^#[0-9a-f]{6}$")
    border: str | None = Field(default=None, pattern=r"^#[0-9a-f]{6}$")
    dataset_id: str
    record: str
    authority: ColorAuthority
    matched_by: ColorMatch
    # Whether the source uses the pair for this line, or for many lines of a network or operator.
    # Derived from how often it occurs.
    scope: Literal["line", "shared"]


class TransitLine(Contract):
    """Routes of the timetable that are one line. Exactly one of `color` and `gap` is given."""

    id: str
    # Number in the national line directory, where the timetable states it.
    slnid: str | None = None
    label: str
    mode: TransitMode
    category: str
    agency: str
    # First and last stop of its most frequent pattern. Tells lines with one name apart.
    ends: tuple[str, str]
    routes: list[str]
    color: LineColor | None = None
    gap: ColorGap | None = None


class ColorSource(Contract):
    dataset_id: str
    version: str
    authority: ColorAuthority
    matched_by: ColorMatch
    # A lower rank wins. Sources of one rank have to agree.
    rank: int
    # Validity, where the source states one.
    first_date: str | None = None
    last_date: str | None = None
    records: int
    records_with_color: int
    records_with_text: int
    records_used: int
    journeys: int | None = None
    journeys_in_timetable: int | None = None
    rejected: dict[str, int]


class ColorCoverage(Contract):
    """Lines, routes and scheduled trips of one mode. No `authority` means no published colour."""

    mode: TransitMode
    authority: ColorAuthority | None = None
    lines: int
    routes: int
    # Over the whole validity of the timetable, also trips the map cannot draw.
    trips: int


class ColorRegistry(Contract):
    """Published colours of the lines of one edition of the timetable."""

    schema_version: Literal["1.0"]
    timetable_dataset_id: str
    # Routes are only valid together with this edition.
    feed_version: str
    sources: list[ColorSource]
    lines: list[TransitLine]
    coverage: list[ColorCoverage]


class PopulationAssumption(Contract):
    """A number the model needs and no source gives."""

    id: str
    value: str
    note: str


# How a published figure relates to the model: it was fitted to it, the figure is only compared with
# it, or there is no such figure.
MeasureGroup = Literal["fitted", "compared", "derived"]


class PopulationMeasure(Contract):
    id: str
    group: MeasureGroup
    label: str
    unit: Literal["people", "households", "percent", "km", "trips"]
    model: float
    reference: float | None
    dataset_id: str
    note: str | None


class PopulationProfile(Contract):
    """Percent of residents on the move in each hour of the day."""

    id: str
    group: MeasureGroup
    label: str
    dataset_id: str
    reference: list[float]
    model: list[float]


class PopulationCheckpoint(Contract):
    """Thousandths of residents per activity at one minute, and on the way. For checking readers."""

    minute: int
    travelling: int
    by_activity: list[int]


class PopulationManifest(Contract):
    """Describes the fictional population in `population.bin`. Records are not people."""

    schema_version: Literal["1.0"]
    path: str
    model_version: str
    # Record numbers are only valid together with this id.
    build_id: str
    seed: str
    classification: Literal["synthetic"]
    profile: Literal["switzerland", "fixture"]
    geography_dataset_id: str
    geography_version: str
    population_date: str
    # The model covers Monday to Friday except these dates.
    excluded_dates: list[str]
    # Everybody in the model, one by one. The file holds a weighted sample of them.
    modelled_households: int
    modelled_residents: int
    modelled_trips: int
    household_records: int
    resident_records: int
    trip_records: int
    weighted_trips: int
    weighted_residents: int
    weighted_households: int
    residents_in_private_households: int
    official_residents: int
    # Names behind the codes in the file, by position.
    ages: list[str]
    roles: list[str]
    activities: list[str]
    dataset_ids: list[str]
    assumptions: list[PopulationAssumption]
    rules: list[str]
    measures: list[PopulationMeasure]
    profiles: list[PopulationProfile]
    checkpoints: list[PopulationCheckpoint]


WalkStatus = Literal["walked", "too_far", "too_near", "no_place"]


class WalkExclusion(Contract):
    """Mapped lines that no walk may use."""

    reason: str
    length_km: float


class WalkNetworkInfo(Contract):
    lines: int
    nodes: int
    length_km: float
    # Separate parts. Only the largest one is used.
    parts: int
    connected_share: float
    # The same share among junctions in built-up places.
    connected_share_settled: float
    excluded: list[WalkExclusion]


class WalkCheckpoint(Contract):
    """Records on a walk at one minute. For checking readers."""

    minute: int
    walking: int


class WalkRegion(Contract):
    """One commune with a checked walking network. The map shows streets everywhere else, too."""

    number: int
    path: str
    bbox: BBox
    # Middle of the junctions where walks begin and end. The middle of a commune can be a glacier.
    center: Position
    resident_records: int
    walking_records: int
    # Trips inside the commune, and how many of them have each status, in the order of `statuses`.
    local_trips: int
    by_status: list[int]
    # Residents each record stands for are included here and nowhere else.
    weighted_walks: int
    ways: int
    lines_used: int
    # 5, 50 and 95 percent of the walks are at most this long.
    distance_m: tuple[int, int, int]
    junctions_usable: int
    network: WalkNetworkInfo
    checkpoints: list[WalkCheckpoint]


class WalkManifest(Contract):
    """Walks of residents of `population.bin`. They are some of its trips, not additional ones."""

    schema_version: Literal["1.0"]
    # Trip numbers are only valid for this build of the population.
    population_build_id: str
    network_dataset_id: str
    network_version: str
    profile_version: str
    seed: str
    classification: Literal["synthetic"]
    # Names behind the codes in the files, by position.
    statuses: list[WalkStatus]
    kinds: list[str]
    dataset_ids: list[str]
    assumptions: list[PopulationAssumption]
    rules: list[str]
    regions: list[WalkRegion]


class RoadExclusion(Contract):
    """Mapped roads that no simulated car may use."""

    reason: str
    length_km: float


class RoadNetworkInfo(Contract):
    """The driving network, including the surroundings of the region."""

    segments: int
    nodes: int
    length_km: float
    # Share of the length from which every other place can be reached, and that can be reached.
    connected_share: float
    connected_share_built_up: float
    # Share of the length with a mapped speed limit.
    limit_share: float
    blocking_points: int
    # Restriction relations by what became of them.
    turn_rules: dict[str, int]
    excluded: list[RoadExclusion]


class RoadHour(Contract):
    """Files for one hour of the day. A drive is in the file of every hour it touches."""

    hour: int
    drives: int
    cars: str
    use: str


class RoadPeople(Contract):
    """Where everybody of a commune lies in one file, in the order of the population's communes."""

    path: str
    # One entry more than there are communes: bytes, and numbers of people.
    offsets: list[int]
    first_person: list[int]


class RoadFit(Contract):
    """Drives on a weekday of one group of residents, in the model and by the survey."""

    group: Literal["purpose", "age", "commune", "region"]
    label: str
    model: int
    reference: int


class RoadStation(Contract):
    """A federal counting station. Cars of a weekday in both directions, without lorries."""

    number: int
    name: str
    road: str
    # Published numbers of the directed edges it counts.
    edges: list[int]
    counted: int
    modelled: int
    counted_evening: int
    modelled_evening: int


class RoadComparison(Contract):
    """All stations together. Ratios are model divided by count."""

    stations: int
    # Stations the counts name, also those whose road was not found.
    published: int
    total_ratio: float
    median_ratio: float
    ratio_25: float
    ratio_75: float
    correlation: float
    morning_ratio: float
    evening_ratio: float


class RoadJams(Contract):
    """What the waiting adds up to. Hours are hours of cars."""

    rounds: int
    roads: int
    driving_h: float
    waiting_h: float
    # Share of the drives that wait at least a minute, and their waits in seconds.
    drives_waiting: float
    median_s: float
    p95_s: float
    # Share of the drives that arrive later than the population plans.
    late_free: float
    late: float
    # Hours of waiting on each simulated day, from the first one without experience to the last.
    by_round: list[float]


class RoadCheckpoint(Contract):
    """Cars at a minute, to check a reader against. `waiting` are those in a queue."""

    minute: int
    driving: int
    waiting: int
    driving_free: int


class RoadManifest(Contract):
    """Simulated cars of everybody in the population, one by one. Nothing here was measured."""

    schema_version: Literal["2.0"]
    build_id: str
    population_build_id: str
    network_dataset_id: str
    network_version: str
    network_digest: str
    profile_version: str
    scenario_version: str
    seed: str
    classification: Literal["synthetic"]
    region: str
    # Entity ids of the areas whose residents may drive.
    area: list[str]
    communes: int
    bbox: BBox
    center: Position
    kinds: list[str]
    dataset_ids: list[str]
    assumptions: list[PopulationAssumption]
    rules: list[str]
    residents: int
    trips: int
    drives: int
    drivers: int
    cars: int
    cars_driven: int
    households_with_a_car: float
    households_with_two_cars: float
    traversals: int
    segments: int
    # The first ones carry cars and have a shape in `network.bin`.
    segments_used: int
    vehicle_km: float
    # 5, 50 and 95%.
    distance_m: tuple[int, int, int]
    drive_s: tuple[int, int, int]
    network: RoadNetworkInfo
    fit: list[RoadFit]
    comparison: RoadComparison
    stations: list[RoadStation]
    jams: RoadJams
    # Cars on the road at every minute of the day, with and without jams.
    course: list[int]
    course_free: list[int]
    network_path: str
    delays_path: str
    hours: list[RoadHour]
    people: RoadPeople
    checkpoints: list[RoadCheckpoint]
    artifacts: list[Artifact]


class FactorInput(Contract):
    """A published figure a factor is made from, with its place in the source."""

    label: str
    record: str
    value: float
    unit: str


class EmissionFactor(Contract):
    """Grams of CO₂ equivalent per kilometre of one mode."""

    id: str
    dataset_id: str
    dataset_version: str
    publisher: str
    source_url: str
    license: str
    license_url: str
    geography: str
    reference_year: int
    mode: TransitMode
    vehicle_class: str
    # Per passenger: the load of the vehicles is already in the figure, so never divide again.
    basis: Literal["passenger_km", "vehicle_km"]
    grams_per_km: float = Field(gt=0)
    unit: str
    boundary: str
    gases: str
    occupancy: str
    classification: Classification
    inputs: list[FactorInput]
    transformation: str
    limitations: list[str]


class EmissionBoundary(Contract):
    """What a total counts. Factors of another boundary are never added to it."""

    id: str
    label: str
    includes: list[str]
    excludes: list[str]


class EmissionRegister(Contract):
    schema_version: Literal["1.0"]
    boundary: EmissionBoundary
    factors: list[EmissionFactor]
