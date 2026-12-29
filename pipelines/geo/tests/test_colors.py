"""Colours of lines: reading them, and never giving one to the wrong line."""

import json
import zipfile
from collections.abc import Mapping
from pathlib import Path

import polars as pl
import pytest

from atlas_geo import paths
from atlas_geo.adapters import colors as adapters
from atlas_geo.adapters.colors import RECORDS, LineColors
from atlas_geo.contracts import Catalog, ColorRegistry, TransitLine
from atlas_geo.report import Report
from atlas_geo.transit import colors
from atlas_geo.transit.colors import Assigned, Origin, Outcome, Route

Built = tuple[Path, Catalog]
OFFICIAL = Origin("official-a", "official", "journey", 1, adapters.gtfs)
SECOND = Origin("official-b", "official", "journey", 1, adapters.gtfs)
COMMUNITY = Origin("community", "community", "operator_line", 2, adapters.community)
RED, BLUE = "#ff0000", "#0000ff"
BASEL, ZURICH, LUCERNE = 8500010, 8503000, 8505000


# --- reading ----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "color"),
    [
        ("090 176 049", "#5ab031"),
        ("000 000 000", "#000000"),
        ("255 255 255", "#ffffff"),
        ("256 000 000", None),
        ("-01 000 000", None),
        ("010 020", None),
        ("", None),
    ],
)
def test_rgb(text: str, color: str | None) -> None:
    assert adapters.rgb(text) == color


@pytest.mark.parametrize(
    ("text", "color"),
    [
        ("E20A16", "#e20a16"),
        ("#e20a16", "#e20a16"),
        ("000000", "#000000"),
        ("", None),
        ("E20A1", None),
        ("red", None),
    ],
)
def test_hexadecimal(text: str, color: str | None) -> None:
    assert adapters.hexadecimal(text) == color


def rows(text: str) -> list[dict[str, str | None]]:
    records, _ = adapters.hrdf_lines(text)
    return records.select("record", "slnid", "label", "background", "text").to_dicts()


def test_hrdf_line_is_spread_over_rows() -> None:
    assert rows(
        "0000002 K ch:1:slnid:1024394\n0000002 N T 020\n0000002 F 255 255 255\n"
        "0000002 B 090 176 049\n0000003 K 68\n0000003 N T 68\n"
    ) == [
        {
            "record": "0000002",
            "slnid": "ch:1:slnid:1024394",
            "label": "020",
            "background": "#5ab031",
            "text": "#ffffff",
        },
        {"record": "0000003", "slnid": None, "label": "68", "background": None, "text": None},
    ]


def test_hrdf_black_background_is_a_colour_and_not_a_gap() -> None:
    assert rows("0000001 N T 1\n0000001 B 000 000 000\n")[0]["background"] == "#000000"


@pytest.mark.parametrize(
    ("properties", "background", "rejected"),
    [
        (["B 001 002 003", "B 001 002 003"], "#010203", {}),
        (["B 001 002 003", "B 001 002 004"], None, {"contradictory": 1}),
        (["B 300 000 000"], None, {"invalid": 1}),
        (["F 255 255 255"], None, {"without_background": 1}),
    ],
)
def test_hrdf_doubtful_colours_are_counted(
    properties: list[str], background: str | None, rejected: Mapping[str, int]
) -> None:
    text = "\n".join(["0000001 N T 1", *(f"0000001 {row}" for row in properties)])
    records, counted = adapters.hrdf_lines(text)
    assert records["background"].to_list() == [background]
    assert records["text"].to_list() == [None]
    assert counted == rejected


def test_hrdf_unknown_property_is_refused() -> None:
    with pytest.raises(ValueError, match="unknown entry"):
        adapters.hrdf_lines("0000001 Z what is this\n")


def journey(number: str, line: str) -> str:
    return (
        f"*Z 000002 000011   101                                     % -- 1 --\n"
        f"*G S   8500010 8500090                                     %\n"
        f"*L {line} 8500010 8500090\n"
        f"*I JY                        {number}                     %\n"
        f"8500010 Basel SBB                    01846                 %\n"
    )


@pytest.mark.parametrize("chunk", [1 << 26, 100])
def test_hrdf_journeys_refer_to_lines(
    tmp_path: Path, chunk: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Also when a journey lies across the border of two chunks, or names its line in text."""
    monkeypatch.setattr(adapters, "_CHUNK", chunk)
    archive = tmp_path / "hrdf.zip"
    with zipfile.ZipFile(archive, "w") as bundle:
        bundle.writestr("LINIE", "0000007 N T S7\n0000007 B 001 002 003\n")
        bundle.writestr("ECKDATEN", "13.12.2026\n11.12.2027\nFahrplan 2027\n")
        bundle.writestr("INFOTEXT_DE", "000000001 ch:1:sjyid:1:a\n000000002 ch:1:sjyid:1:b\n")
        bundle.writestr(
            "FPLAN",
            journey("000000001", "#0000007") * 2 + journey("000000002", "S7      "),
        )
    source = adapters.hrdf(archive)
    assert source.links.rows() == [("ch:1:sjyid:1:a", "0000007")]
    assert (str(source.first), str(source.last)) == ("2026-12-13", "2027-12-11")


# --- matching ---------------------------------------------------------------------------------


def route(
    name: str,
    label: str = "S1",
    places: tuple[int, ...] = (1, 2, 3),
    cantons: Mapping[str, int] | None = None,
    agency: str = "11",
) -> Route:
    return Route(
        name, agency, "SBB", label, "S", "rail", frozenset(places), cantons or {}, 10, ("A", "B")
    )


def record(name: str, background: str | None, **more: str) -> dict[str, str | None]:
    return {"record": name, "label": "S1", "background": background, **more}


def source(records: list[dict[str, str | None]], **links: list[str]) -> LineColors:
    """Records, and for each of them the ids of its journeys."""
    pairs = [(journey, name) for name, ids in links.items() for journey in ids]
    return LineColors(
        pl.DataFrame(records, schema=RECORDS),
        pl.DataFrame(pairs, schema={"journey_id": pl.String, "record": pl.String}, orient="row"),
    )


def journeys(**by_route: list[str]) -> pl.DataFrame:
    pairs = [(name, journey) for name, ids in by_route.items() for journey in ids]
    return pl.DataFrame(
        pairs, schema={"route_id": pl.String, "journey_id": pl.String}, orient="row"
    )


def resolve(
    routes: list[Route], trips: pl.DataFrame, *read: tuple[Origin, LineColors]
) -> dict[str, Outcome]:
    return colors.resolve(routes, trips, read, Report())[0]


def background(outcome: Outcome) -> str:
    return outcome.colors[0] if isinstance(outcome, Assigned) else outcome


def test_shared_journeys_carry_the_colour() -> None:
    found = resolve(
        [route("a"), route("b")],
        journeys(a=["1", "2"], b=["3"]),
        (OFFICIAL, source([record("x", RED), record("y", None)], x=["1", "2"], y=["3"])),
    )
    assert background(found["a"]) == RED
    assert found["b"] == "not_published"


def test_a_few_shared_journeys_are_not_enough() -> None:
    trips = journeys(a=[str(number) for number in range(10)])
    few = source([record("x", RED)], x=["1", "2"])
    assert resolve([route("a")], trips, (OFFICIAL, few))["a"] == "ambiguous"


def test_route_whose_journeys_have_two_colours_gets_none() -> None:
    both = source([record("x", RED), record("y", BLUE)], x=["1"], y=["2"])
    assert resolve([route("a")], journeys(a=["1", "2"]), (OFFICIAL, both))["a"] == "ambiguous"


def test_official_colour_wins_over_the_community() -> None:
    listed = source([record("c", BLUE, agency_id="11", network="schweiz-fernverkehr-sbb")])
    for order in (1, -1):
        read = [(OFFICIAL, source([record("x", RED)], x=["1"])), (COMMUNITY, listed)][::order]
        assert background(resolve([route("a")], journeys(a=["1"]), *read)["a"]) == RED


def test_disagreement_of_equal_sources_leaves_no_colour() -> None:
    """Not even that of a weaker source, which cannot settle it."""
    listed = source([record("c", BLUE, agency_id="11", network="schweiz-fernverkehr-sbb")])
    found = resolve(
        [route("a")],
        journeys(a=["1"]),
        (OFFICIAL, source([record("x", RED)], x=["1"])),
        (SECOND, source([record("x", BLUE)], x=["1"])),
        (COMMUNITY, listed),
    )
    assert found["a"] == "conflict"


def listed(network: str, color: str = RED, label: str = "S 1", agency: str = "11") -> LineColors:
    return source([record("c", color, label=label, agency_id=agency, network=network)])


def test_one_label_in_three_regions() -> None:
    routes = [
        route("basel", places=(BASEL, 1, 2)),
        route("zurich", places=(ZURICH, 3, 4)),
        route("lucerne", places=(LUCERNE, 5, 6)),
    ]
    both = LineColors(
        pl.concat(
            [
                listed("s-bahn-basel").records,
                listed("s-bahn-zentralschweiz-sbb", BLUE).records,
            ]
        ),
        source([]).links,
    )
    found = resolve(routes, journeys(), (COMMUNITY, both))
    assert {name: background(outcome) for name, outcome in found.items()} == {
        "basel": RED,
        "lucerne": BLUE,
        "zurich": "not_published",
    }


def test_operator_with_the_same_label_elsewhere_gets_nothing() -> None:
    found = resolve([route("a"), route("b", agency="99")], journeys(), (COMMUNITY, listed("rhb")))
    assert background(found["a"]) == RED
    assert found["b"] == "not_published"


def test_two_lines_that_fit_one_row_are_ambiguous() -> None:
    apart = [route("a", places=(1, 2)), route("b", places=(8, 9))]
    found = resolve(apart, journeys(), (COMMUNITY, listed("rhb")))
    assert set(found.values()) == {"ambiguous"}
    together = [route("a", places=(1, 2, 3)), route("b", places=(2, 3, 9))]
    found = resolve(together, journeys(), (COMMUNITY, listed("rhb")))
    assert {background(outcome) for outcome in found.values()} == {RED}


def test_region_is_decided_by_most_stops() -> None:
    row = listed("mobiju-pag", label="1", agency="801")
    inside = route("a", "1", (1, 2), {"JU": 5, "BE": 5}, "801")
    outside = route("b", "1", (8, 9), {"JU": 1, "BE": 5}, "801")
    unknown = route("c", "1", (11, 12), {}, "801")
    found = resolve([inside, outside, unknown], journeys(), (COMMUNITY, row))
    assert background(found["a"]) == RED
    assert {found["b"], found["c"]} == {"not_published"}


def test_network_nobody_has_checked_is_not_used() -> None:
    report = Report()
    found, _ = colors.resolve(
        [route("a")], journeys(), [(COMMUNITY, listed("new-network"))], report
    )
    assert found["a"] == "not_published"
    assert report.counts["transit_color_records"]["community"] == {"network_not_checked": 1}


def test_label_keeps_leading_zeros_and_prefixes() -> None:
    routes = [route("a", "01"), route("b", "1"), route("c", "N1")]
    found = resolve(routes, journeys(), (COMMUNITY, listed("rhb", label="1")))
    assert {name: background(outcome) for name, outcome in found.items()} == {
        "a": "not_published",
        "b": RED,
        "c": "not_published",
    }


# --- lines ------------------------------------------------------------------------------------


def lines(
    routes: list[Route], outcomes: Mapping[str, Outcome], slnids: Mapping[str, str]
) -> list[TransitLine]:
    return colors.group_lines(routes, outcomes, slnids, {"official-a": set()})


def test_lines_take_the_number_of_the_directory_or_their_first_route() -> None:
    routes = [
        route("91-1-A-j27-1", places=(1, 2, 3)),
        route("91-1-B-j27-1", places=(2, 3, 4)),
        route("91-1-C-j27-1", places=(7, 8, 9)),
    ]
    outcomes: dict[str, Outcome] = {item.id: "not_published" for item in routes}
    slnids = {routes[0].id: "ch:1:slnid:7", routes[1].id: "ch:1:slnid:7"}
    assert [(line.id, len(line.routes)) for line in lines(routes, outcomes, slnids)] == [
        ("ch:1:slnid:7", 2),
        ("gtfs:91-1-C", 1),
    ]


def test_routes_with_different_answers_stay_apart() -> None:
    routes = [route("91-1-A-j27-1"), route("91-1-B-j27-1")]
    outcomes: dict[str, Outcome] = {
        routes[0].id: Assigned(OFFICIAL, "x", (RED, None, None)),
        routes[1].id: "not_published",
    }
    found = lines(routes, outcomes, dict.fromkeys(outcomes, "ch:1:slnid:7"))
    assert [(line.id, line.color is None, line.gap) for line in found] == [
        ("gtfs:91-1-A", False, None),
        ("gtfs:91-1-B", True, "not_published"),
    ], "one number for two lines would not be an id"


# --- files ------------------------------------------------------------------------------------


def registry(folder: Path) -> ColorRegistry:
    return ColorRegistry.model_validate_json((folder / "colors.json").read_text("utf-8"))


def routes_of(folder: Path) -> set[str]:
    from test_transit import manifest, read

    return {
        route["id"]
        for mode in manifest(folder).modes
        for route in read(folder / mode.path)[0]["routes"]
    }


def test_extract_has_community_colours_and_gaps(built: Built) -> None:
    found = registry(built[0])
    by_label = {line.label: line for line in found.lines if line.mode == "rail"}
    s21 = by_label["S21"].color
    assert s21 is not None
    assert (s21.background, s21.text, s21.authority) == ("#00908c", "#ffffff", "community")
    assert any(line.gap == "not_published" for line in found.lines)
    raw = json.loads((built[0] / "colors.json").read_text("utf-8"))
    assert all(("color" in line) != ("gap" in line) for line in raw["lines"]), "never both or null"


@pytest.fixture(scope="module")
def published() -> ColorRegistry:
    return registry(paths.WEB_DATA)


def test_published_registry_covers_every_route_once(published: ColorRegistry) -> None:
    listed = [route for line in published.lines for route in line.routes]
    assert len(listed) == len(set(listed))
    assert routes_of(paths.WEB_DATA) <= set(listed)
    assert len({line.id for line in published.lines}) == len(published.lines)


@pytest.mark.parametrize(
    ("line", "agency", "pair", "dataset"),
    [
        # Read by hand from the source files.
        ("20", "Lausanne-Echallens-Bercher", ("#5ab031", "#ffffff"), colors.HRDF),
        ("M2", "Transports Publics de la Région Lausannoise", ("#ee1490", None), colors.HRDF),
        ("4", "Verkehrsbetriebe Zürich", ("#11296f", "#ffffff"), colors.ZVV),
        ("IC1", "Schweizerische Bundesbahnen SBB", ("#dd3221", "#ffffff"), colors.COMMUNITY),
    ],
)
def test_published_colours_equal_their_source(
    published: ColorRegistry, line: str, agency: str, pair: tuple[str, str | None], dataset: str
) -> None:
    label = "R20" if line == "20" else line
    found = [
        item.color
        for item in published.lines
        if item.label == label and item.agency.startswith(agency)
    ]
    assert [(c.background, c.text, c.dataset_id) for c in found if c] == [(*pair, dataset)]


def test_s9_has_a_colour_only_where_one_is_known(published: ColorRegistry) -> None:
    """SBB runs three lines of this name: near Basel, near Lucerne and through Zürich."""
    found = {
        frozenset(line.ends): line.color.background if line.color else line.gap
        for line in published.lines
        if line.label == "S9" and line.agency == "Schweizerische Bundesbahnen SBB"
    }
    assert found.pop(frozenset({"Olten", "Sissach"})) == "#64358c"
    assert found.pop(frozenset({"Luzern", "Lenzburg"})) == "#a3cf45"
    assert list(found.values()) == ["not_published"]
