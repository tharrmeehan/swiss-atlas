import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { AppState } from "../src/app/state";
import type { Entity } from "../src/domain/contracts";
import { Inspector, type PlaceSelection } from "../src/features/inspector/Inspector";
import { LayerPanel } from "../src/features/layers/LayerPanel";
import { defaultOpacities, defaultVisibility } from "../src/features/layers/registry";
import { SearchBox } from "../src/features/search/SearchBox";
import { Playback } from "../src/features/mobility/playback";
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
    selection: null,
    mapStatus: "ready",
    failed: [],
  };
  const setup = (change: Partial<AppState>, zoom = 7) => {
    const onToggle = vi.fn();
    render(
      <LayerPanel
        state={{ ...state, ...change }}
        playback={playback}
        zoom={zoom}
        open
        onOpenChange={nothing}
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
});

describe("Inspector", () => {
  const show = (selection: PlaceSelection, onSelect: (entity: Entity) => void = nothing) =>
    render(
      <Inspector
        selection={selection}
        playback={playback}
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
