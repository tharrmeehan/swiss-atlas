"""OpenStreetMap → ways, tagged points and turn restrictions for motor traffic, as mapped.

Nothing is decided here. What a car may use is in `roads/profile.py`, which reads the raw tags.
"""

from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

import osmium

# Every value of `highway` a car could be asked about. Footways, cycleways, steps and the like are
# not read at all. Neither are ferries and car trains, which are no highways in OpenStreetMap.
HIGHWAYS = frozenset(
    {
        "motorway",
        "motorway_link",
        "trunk",
        "trunk_link",
        "primary",
        "primary_link",
        "secondary",
        "secondary_link",
        "tertiary",
        "tertiary_link",
        "unclassified",
        "residential",
        "living_street",
        "road",
        "service",
        "track",
        "pedestrian",
        "busway",
    }
)
_POINT_KEYS = ("barrier", "highway")

BBox = tuple[float, float, float, float]


@dataclass(frozen=True)
class Way:
    id: int
    nodes: tuple[int, ...]
    tags: Mapping[str, str]


@dataclass(frozen=True)
class Restriction:
    """A relation of type `restriction`. Members are ids; ways and nodes have separate numbers."""

    id: int
    tags: Mapping[str, str]
    origin: tuple[int, ...]
    target: tuple[int, ...]
    via_nodes: tuple[int, ...]
    via_ways: tuple[int, ...]


@dataclass(frozen=True)
class RoadData:
    ways: list[Way]
    # Longitude and latitude of every node of the ways.
    position: dict[int, tuple[float, float]]
    # Tags of barriers, signals and signs on these ways.
    points: dict[int, Mapping[str, str]]
    restrictions: list[Restriction]


def read(path: Path, bbox: BBox) -> RoadData:
    """All of it that touches a box in degrees. Ways are kept whole, never cut at the box."""
    west, south, east, north = bbox
    ways: list[Way] = []
    position: dict[int, tuple[float, float]] = {}
    points: dict[int, Mapping[str, str]] = {}
    restrictions: list[Restriction] = []

    source = (
        osmium.FileProcessor(str(path))
        .with_locations()
        .with_filter(osmium.filter.KeyFilter("highway", "barrier", "type"))
    )
    for item in source:
        if isinstance(item, osmium.osm.Node):
            if west <= item.lon <= east and south <= item.lat <= north:
                tags = dict(item.tags)
                if any(key in tags for key in _POINT_KEYS):
                    points[item.id] = tags
        elif isinstance(item, osmium.osm.Way):
            if item.tags.get("highway") not in HIGHWAYS:
                continue
            # An extract can miss nodes of ways that cross its edge.
            nodes = [(node.ref, node.lon, node.lat) for node in item.nodes if node.location.valid()]
            if len(nodes) < 2 or not any(
                west <= lon <= east and south <= lat <= north for _, lon, lat in nodes
            ):
                continue
            position.update({ref: (lon, lat) for ref, lon, lat in nodes})
            ways.append(Way(item.id, tuple(ref for ref, _, _ in nodes), dict(item.tags)))
        elif isinstance(item, osmium.osm.Relation) and item.tags.get("type") == "restriction":
            restrictions.append(_restriction(item))
    # Restrictions have no position of their own. Those of other regions name ways nobody has read.
    known = {way.id for way in ways}
    return RoadData(
        ways=sorted(ways, key=lambda way: way.id),
        position=position,
        points={node: tags for node, tags in points.items() if node in position},
        restrictions=sorted(
            (rule for rule in restrictions if known.intersection(rule.origin)),
            key=lambda rule: rule.id,
        ),
    )


def write(data: RoadData, path: Path) -> None:
    """Store what `read` returned as a small extract that it can read again."""
    path.parent.mkdir(parents=True, exist_ok=True)
    partial = path.with_name(f"part-{path.name}")
    partial.unlink(missing_ok=True)
    mutable = osmium.osm.mutable
    with osmium.SimpleWriter(str(partial)) as out:
        for node, place in sorted(data.position.items()):
            out.add_node(mutable.Node(id=node, location=place, tags=data.points.get(node, {})))
        for way in data.ways:
            out.add_way(mutable.Way(id=way.id, nodes=way.nodes, tags=way.tags))
        for rule in data.restrictions:
            members = [
                *(("w", ref, "from") for ref in rule.origin),
                *(("n", ref, "via") for ref in rule.via_nodes),
                *(("w", ref, "via") for ref in rule.via_ways),
                *(("w", ref, "to") for ref in rule.target),
            ]
            out.add_relation(mutable.Relation(id=rule.id, members=members, tags=rule.tags))
    partial.replace(path)


def _restriction(item: osmium.osm.Relation) -> Restriction:
    members = [(member.role, member.type, member.ref) for member in item.members]

    def of(role: str, kind: str) -> tuple[int, ...]:
        return tuple(ref for name, type_, ref in members if name == role and type_ == kind)

    return Restriction(
        id=item.id,
        tags=dict(item.tags),
        origin=of("from", "w"),
        target=of("to", "w"),
        via_nodes=of("via", "n"),
        via_ways=of("via", "w"),
    )
