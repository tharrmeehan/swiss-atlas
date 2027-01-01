import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { defaultPopulation, defaultRoads, defaultScenarios, type AppState } from "../src/app/state";
import type { Entity } from "../src/domain/contracts";
import { Inspector, type PlaceSelection } from "../src/features/inspector/Inspector";
import { LayerPanel } from "../src/features/layers/LayerPanel";
import { defaultOpacities, defaultVisibility } from "../src/features/layers/registry";
import { SearchBox } from "../src/features/search/SearchBox";
import { Encoding } from "../src/features/mobility/encoding";
import { Playback } from "../src/features/mobility/playback";
import { ColorCatalog } from "../src/features/mobility/ui/ColorCatalog";
import type { ColorControl } from "../src/features/mobility/ui/ColorLegend";
import { color, line, registry } from "./mobility/registry";
import { atlas, catalog, entity } from "./published";

const nothing = () => undefined;
/** Never started, so every timetable stays in the loading state. */
const playback = new Playback({ autoplay: false, reducedMotion: true });

describe("SearchBox", () => {
  const setup = () => {
    const onSelect = vi.fn<(entity: Entity) => void>();
    render(<SearchBox atlas={atlas} error={null} onRetry={nothing} onSelect={onSelect} />);
    return { onSelect, input: screen.getByRole("combobox", { name: "Search places" }) };
  };

  it("offers real places before anything is typed", async () => {
    const { input } = setup();
    await userEvent.click(input);
    const options = screen.getAllByRole("option").map((option) => option.textContent);
    expect(options).toHaveLength(8);
    expect(options[0]).toContain("Zürich");
    expect(options.at(-1)).toContain("St. Moritz");
  });

  it("selects with the keyboard", async () => {
    const { input, onSelect } = setup();
    await userEvent.type(input, "Zürich{ArrowDown}{ArrowDown}");
    const active = document.getElementById(input.getAttribute("aria-activedescendant") ?? "");
    expect(active).toHaveTextContent("Commune in canton Zürich");
    await userEvent.keyboard("{Enter}");
    expect(onSelect.mock.lastCall?.[0].id).toBe("municipality:261");
    expect(input).toHaveValue("");
  });

  it("takes the best match on Enter", async () => {
    const { input, onSelect } = setup();
    await userEvent.type(input, "zermatt{Enter}");
    expect(onSelect.mock.lastCall?.[0].id).toBe("municipality:6300");
  });

  it("explains an empty result", async () => {
    const { input, onSelect } = setup();
    await userEvent.type(input, "Atlantis{Enter}");
    expect(screen.getByRole("status")).toHaveTextContent("Nothing called “Atlantis”");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("closes with Escape, then clears", async () => {
    const { input } = setup();
    await userEvent.type(input, "Bern{Escape}");
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).toHaveValue("Bern");
    await userEvent.keyboard("{Escape}");
    expect(input).toHaveValue("");
  });

  it("is disabled while loading and offers a retry after an error", async () => {
    const onRetry = vi.fn();
    const { rerender } = render(
      <SearchBox atlas={null} error={null} onRetry={onRetry} onSelect={nothing} />,
    );
    expect(screen.getByRole("combobox")).toBeDisabled();
    rerender(<SearchBox atlas={null} error="HTTP 500" onRetry={onRetry} onSelect={nothing} />);
    await userEvent.click(screen.getByRole("button", { name: "Load places again" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe("LayerPanel", () => {
  const state: AppState = {
    theme: "light",
    visible: defaultVisibility,
    opacity: defaultOpacities,
    colorBy: "line",
    quality: "balanced",
    selection: null,
    population: defaultPopulation,
    roads: defaultRoads,
    scenarios: defaultScenarios,
    mapStatus: "ready",
    failed: [],
  };
  const lines = registry([line("a", { mode: "tram", color: color() }), line("b")]);
  const setup = (change: Partial<AppState>, zoom = 7, control: Partial<ColorControl> = {}) => {
    const onToggle = vi.fn();
    const by = { ...state, ...change }.colorBy;
    render(
      <LayerPanel
        state={{ ...state, ...change }}
        playback={playback}
        zoom={zoom}
        color={{
          encoding: new Encoding(by, lines, "light"),
          wanted: by,
          status: "ready",
          onChange: nothing,
          onRetry: nothing,
          onExplain: nothing,
          ...control,
        }}
        buildings="off"
        onQuality={nothing}
        onToggle={onToggle}
        onOpacity={nothing}
        onReset={nothing}
      />,
    );
    return onToggle;
  };

  it("toggles a layer by its label", async () => {
    const onToggle = setup({});
    await userEvent.click(screen.getByRole("checkbox", { name: "Railways" }));
    expect(onToggle).toHaveBeenCalledWith("rail");
  });

  it("explains why a switched-on layer is not visible yet", () => {
    setup({}, 7);
    expect(screen.getByRole("checkbox", { name: "Communes" })).toHaveAccessibleDescription(
      "Zoom in to see this layer",
    );
  });

  it("marks every layer of a failed source", () => {
    setup({ failed: ["mobility"] }, 12);
    expect(screen.getAllByText("Could not be loaded")).toHaveLength(5);
  });

  it("shows the density classes only while the layer is on", () => {
    setup({ visible: { ...defaultVisibility, density: true } });
    const scale = screen.getByRole("list", { name: "People per square kilometre" });
    expect(within(scale).getAllByRole("listitem")).toHaveLength(6);
  });

  it("chooses what the colours mean and explains the choice", async () => {
    const onChange = vi.fn();
    setup({}, 7, { onChange });
    expect(screen.getByText("Official, 25% of trips")).toBeVisible();
    expect(screen.getByText("Not published, 75%")).toBeVisible();
    await userEvent.selectOptions(screen.getByLabelText("Colour by"), "Operator");
    expect(onChange).toHaveBeenCalledWith("operator");
  });

  it.each([
    ["category", "InterRegio and panorama trains"],
    ["operator", "Testbahn"],
    ["state", "Standing at a stop"],
  ] as const)("has a legend for colours by %s", (colorBy, entry) => {
    setup({ colorBy });
    expect(screen.getByText(entry)).toBeVisible();
  });

  it("says so when the line colours are missing, and can ask for them again", async () => {
    const onRetry = vi.fn();
    setup({}, 7, { encoding: new Encoding("line", null, "light"), status: "failed", onRetry });
    expect(screen.getByRole("alert")).toHaveTextContent("Colours show the means of transport.");
    expect(screen.getByLabelText("Colour by")).toHaveValue("line");
    await userEvent.click(screen.getByRole("button", { name: "Load line colours again" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe("ColorCatalog", () => {
  const lines = registry([
    line("zurich", { label: "4", mode: "tram", category: "T", agency: "Zürich", color: color() }),
    line("basel", {
      label: "14",
      mode: "tram",
      category: "T",
      agency: "Basel",
      color: color({ authority: "community", background: "#ef7d00", scope: "shared" }),
    }),
    line("unclear", { label: "4", mode: "bus", category: "B", gap: "ambiguous" }),
  ]);
  const setup = () => {
    render(<ColorCatalog lines={lines} catalog={catalog} theme="light" headingRef={null} />);
    return () => screen.getByText(/ of 3 lines/).textContent;
  };

  it("finds lines by their exact name and by operator", async () => {
    const count = setup();
    const input = screen.getByRole("searchbox", { name: "Line or operator" });
    await userEvent.type(input, "4");
    expect(count()).toBe("2 of 3 lines");
    await userEvent.type(input, " zurich");
    expect(count()).toBe("1 of 3 lines");
    expect(screen.getByText("#1565a8")).toBeVisible();
    expect(screen.getByText("Adorf – Cestadt")).toBeVisible();
  });

  it("filters by status and gives the reason for a gap", async () => {
    const count = setup();
    await userEvent.selectOptions(screen.getByLabelText("Colour"), "Not published");
    expect(count()).toBe("1 of 3 lines");
    expect(screen.getByText(/not clearly for this line/)).toBeVisible();
    await userEvent.selectOptions(screen.getByLabelText("Transport"), "Trams and metro");
    expect(count()).toBe("0 of 3 lines");
  });

  it("keeps the published values where the sign shows another text colour", async () => {
    setup();
    await userEvent.selectOptions(screen.getByLabelText("Colour"), "Community");
    expect(screen.getByText("14")).toHaveStyle({ background: "#ef7d00", color: "#000000" });
    expect(screen.getByText("#ffffff")).toBeVisible();
    expect(screen.getByText(/not official, shared by many lines/)).toBeVisible();
    expect(screen.getByText(/published one is hard to read/)).toBeVisible();
  });
});

describe("Inspector", () => {
  const show = (selection: PlaceSelection, onSelect: (entity: Entity) => void = nothing) =>
    render(
      <Inspector
        selection={selection}
        playback={playback}
        encoding={new Encoding("line", null, "light")}
        onSelectTrip={nothing}
        atlas={atlas}
        catalog={catalog}
        onSelect={onSelect}
        onLocate={nothing}
        onClose={nothing}
        headingRef={null}
      />,
    );
  const fact = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling;

  it("shows a commune with its source and dates", async () => {
    const onSelect = vi.fn<(entity: Entity) => void>();
    show({ kind: "entity", id: "municipality:371" }, onSelect);
    expect(screen.getByRole("heading", { name: "Biel/Bienne" })).toBeVisible();
    expect(fact("Population")).toHaveTextContent("Permanent residents on 31 December 2024");
    expect(fact("Commune number")).toHaveTextContent("371");
    expect(screen.getByRole("link", { name: "swissBOUNDARIES3D" })).toBeVisible();
    expect(screen.getByText(/As of 1 January 2026/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Bern" }));
    expect(onSelect.mock.lastCall?.[0].id).toBe("canton:2");
  });

  it("says that a passenger count is not published instead of showing zero", () => {
    const station = atlas.entities.find(
      (item) => item.kind === "station" && item.passengers === undefined,
    );
    show({ kind: "entity", id: station?.id ?? "" });
    expect(fact("Passengers per day")).toHaveTextContent("Not published");
  });

  it("labels calculated values as derived", () => {
    show({ kind: "entity", id: "road:A1" });
    expect(screen.getByText(/Derived by Swiss Atlas from/)).toBeVisible();
    expect(entity("road:A1").classification).toBe("derived");
  });

  it("does not present a rail section as live traffic", () => {
    show({
      kind: "rail_segment",
      segment: {
        id: "rail:x",
        from_name: "Bern",
        to_name: "Thun",
        operator_code: "SBB",
        gauge: "1435 mm",
        electrification: "not electrified",
        tracks: 2,
        length_km: 3.14,
        network: "rail",
      },
    });
    expect(screen.getByText(/neither timetables nor train positions/)).toBeVisible();
    expect(fact("Power supply")).toHaveTextContent("Not electrified");
  });

  it("names a rail section by the ends that are known", () => {
    show({
      kind: "rail_segment",
      segment: {
        id: "rail:y",
        from_name: "Broc-Village",
        operator_code: "TPF",
        gauge: "1435 mm",
        electrification: "AC 16.7 Hz",
        tracks: 1,
        length_km: 3.07,
        network: "rail",
      },
    });
    expect(screen.getByRole("heading", { name: "Broc-Village" })).toBeVisible();
  });

  it("renders nothing for an unknown id", () => {
    const { container } = show({ kind: "entity", id: "municipality:0" });
    expect(container).toBeEmptyDOMElement();
  });
});
