import { gzipSync } from "node:zlib";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TransitManifest } from "../../src/domain/contracts";
import type { Place, Snapshot } from "../../src/features/mobility/engine/evaluate";
import { Playback } from "../../src/features/mobility/playback";
import { Population } from "../../src/features/population/model";
import { Walks, type WalkerStage } from "../../src/features/walking/model";
import { WalkCoverage } from "../../src/features/walking/ui/WalkCoverage";
import { WalkerPanel } from "../../src/features/walking/ui/WalkerPanel";
import { WalkSection } from "../../src/features/walking/ui/WalkSection";
import { manifest as populationManifest } from "../population/sample";
import { atlas } from "../published";
import { COMMUNE, populationFile, regionFile, walkManifest } from "./sample";

const transit: TransitManifest = {
  schemaVersion: "1.0",
  datasetId: "test",
  feedVersion: "test",
  timezone: "Europe/Berlin",
  firstDate: "2027-01-04",
  lastDate: "2027-01-17",
  latestMinute: 1440,
  modes: [],
};
const zip = (buffer: ArrayBuffer) => new Response(gzipSync(new Uint8Array(buffer)));
const [TOWN, COUNTRY] = [14, 7];
const WINTERTHUR: [number, number, number, number] = [8.7, 47.48, 8.75, 47.52];

let requested: string[];
let answers: Record<string, () => Response>;
let playback: Playback;
let population: Population;
let walks: Walks;
let drawn: { count: number; selected: Place | null };
let followed: Place[];
let zoom: number;
const stage: WalkerStage = {
  drawWalkers: (snapshots: readonly Snapshot[], selected) => {
    drawn = { count: snapshots.reduce((sum, { count }) => sum + count, 0), selected };
  },
  zoom: () => zoom,
  follow: (place) => followed.push(place),
};

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  requested = [];
  followed = [];
  drawn = { count: 0, selected: null };
  zoom = TOWN;
  answers = {
    "transit.json": () => Response.json(transit),
    "population.json": () =>
      Response.json({
        ...populationManifest,
        householdRecords: 2,
        residentRecords: 6,
        tripRecords: 10,
      }),
    "population.bin": () => zip(populationFile()),
    "walks.json": () => Response.json(walkManifest),
    "walks-230.bin": () => zip(regionFile()),
  };
  vi.stubGlobal("fetch", (url: string) => {
    const name = url.split("/").at(-1) ?? "";
    requested.push(name);
    return Promise.resolve(answers[name]?.() ?? new Response(null, { status: 404 }));
  });
  playback = new Playback({ at: "2027-01-13T08:05", autoplay: false, reducedMotion: false });
  population = new Population(playback);
  walks = new Walks(playback, population);
  playback.start();
  population.start();
  walks.start();
  walks.attach(stage);
  await vi.waitFor(() => {
    expect(playback.view().calendar).not.toBeNull();
  });
});

afterEach(() => {
  walks.stop();
  population.stop();
  playback.stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(): Promise<void> {
  population.show("present");
  walks.show(true);
  await vi.waitFor(() => {
    expect(walks.view().status).toBe("ready");
  });
}
const region = () => walks.view().regions[COMMUNE];
const ready = () =>
  vi.waitFor(() => {
    expect(region()).toBe("ready");
  });
const go = (text: string) => {
  const instant = playback.view().calendar?.parse(text);
  act(() => {
    playback.seek(instant ?? NaN);
  });
};

describe("loading walks", () => {
  it("waits for the population, and for a commune to come into view", async () => {
    walks.show(true);
    walks.look(WINTERTHUR, TOWN);
    expect(requested).not.toContain("walks.json");
    await open();
    await ready();
    expect(walks.view().inView).toEqual([COMMUNE]);
    expect(requested.filter((name) => name === "walks-230.bin")).toHaveLength(1);
  });

  it("loads nothing for the whole country or another place", async () => {
    await open();
    walks.look([5.9, 45.8, 10.5, 47.8], COUNTRY);
    walks.look([6.1, 46.1, 6.2, 46.3], TOWN);
    expect(region()).toBeUndefined();
    expect(walks.view().inView).toEqual([]);
  });

  it("refuses walks of another build and recovers on request", async () => {
    answers["walks-230.bin"] = () => zip(regionFile({ build: "other" }));
    await open();
    walks.look(WINTERTHUR, TOWN);
    await vi.waitFor(() => {
      expect(region()).toBe("failed");
    });
    answers["walks-230.bin"] = () => zip(regionFile());
    walks.retry();
    await ready();
  });

  it("refuses a manifest of another build", async () => {
    answers["walks.json"] = () => Response.json({ ...walkManifest, populationBuildId: "other" });
    population.show("present");
    walks.show(true);
    await vi.waitFor(() => {
      expect(walks.view().status).toBe("failed");
    });
  });
});

it("offers its places while walkers are switched off, and loads no way for them", async () => {
  population.show("present");
  walks.look(WINTERTHUR, TOWN);
  await vi.waitFor(() => {
    expect(walks.view()).toMatchObject({ status: "ready", inView: [COMMUNE] });
  });
  expect(requested).not.toContain("walks-230.bin");
  expect(await walks.another()).toBe(1);
});

describe("drawing walkers", () => {
  it("shows them in towns only, and the selected one always", async () => {
    await open();
    walks.look(WINTERTHUR, TOWN);
    await ready();
    await vi.waitFor(() => {
      expect(drawn.count).toBe(1);
    });
    zoom = COUNTRY;
    walks.look(WINTERTHUR, COUNTRY);
    await vi.waitFor(() => {
      expect(drawn.count).toBe(0);
    });
    expect(drawn.selected).toBeNull();
    walks.select(1);
    walks.follow(true);
    await vi.waitFor(() => {
      expect(drawn.selected).not.toBeNull();
      expect(followed.length).toBeGreaterThan(0);
    });
    walks.show(false);
    zoom = TOWN;
    walks.look(WINTERTHUR, TOWN);
    await vi.waitFor(() => {
      expect(drawn).toMatchObject({ count: 0, selected: { state: 0 } });
    });
  });

  it("shows nobody on days without a model", async () => {
    await open();
    walks.look(WINTERTHUR, TOWN);
    await ready();
    walks.select(1);
    go("2027-01-16T08:05");
    await vi.waitFor(() => {
      expect(drawn).toEqual({ count: 0, selected: null });
      expect(walks.view().walking).toEqual({});
    });
    expect(await walks.another()).toBeNull();
  });

  it("changes no count of the population", async () => {
    await open();
    const before = population.view().presence;
    const sums = [before?.there.slice(), before?.residents.slice()];
    walks.look(WINTERTHUR, TOWN);
    await ready();
    await vi.waitFor(() => {
      expect(walks.view().walking).toEqual({ [COMMUNE]: 1 });
    });
    const after = population.view().presence;
    expect([after?.there, after?.residents]).toEqual(sums);
  });

  it("finds the walker under the pointer", async () => {
    await open();
    walks.look(WINTERTHUR, TOWN);
    await ready();
    walks.select(1);
    await vi.waitFor(() => {
      expect(drawn.selected).not.toBeNull();
    });
    const { x, y } = drawn.selected ?? { x: NaN, y: NaN };
    expect(walks.pick(x + 1e-8, y, 1e-7)).toBe(1);
    expect(walks.pick(x + 1e-3, y, 1e-7)).toBeNull();
  });
});

describe("a random walker", () => {
  it("is somebody under way, and the next press gives somebody else if there is one", async () => {
    await open();
    expect(await walks.another()).toBe(1);
    go("2027-01-13T08:15");
    walks.select(1);
    expect(await walks.another()).toBe(5);
    // Nobody walks at noon. The next to leave is resident 1 on the way back.
    go("2027-01-13T12:30");
    expect(await walks.another()).toBe(1);
  });
});

describe("what the interface says", () => {
  const section = (number: number, onAnother = vi.fn()) => {
    const person = population.person(number);
    if (!person) throw new Error("no such resident");
    const onFollow = vi.fn();
    const onShowWay = vi.fn();
    const view = render(
      <WalkSection
        {...{ walks, population, playback, person, atlas, onFollow, onShowWay, onAnother }}
        following={false}
      />,
    );
    return { ...view, onFollow, onShowWay, onAnother };
  };

  it("describes the walk under way and moves the shared clock to the next one", async () => {
    await open();
    walks.select(1);
    await ready();
    const { onFollow, onShowWay } = section(1);
    expect(screen.getByTestId("walk-now")).toHaveTextContent("Walking, 400 m of 800 m");
    expect(screen.getByText("Synthetic, estimated")).toBeInTheDocument();
    expect(screen.getByText("10 min, so 4.8 km/h on average")).toBeInTheDocument();
    expect(screen.getByText(/60% on paths/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Follow" }));
    expect(onFollow).toHaveBeenCalledWith(true);
    await userEvent.click(screen.getByRole("button", { name: "Show way" }));
    expect(onShowWay).toHaveBeenCalledWith(expect.objectContaining({ departure: 480 }));

    go("2027-01-13T12:00");
    expect(screen.getByTestId("walk-now")).toHaveTextContent("Next walk at 16:40");
    await userEvent.click(screen.getByRole("button", { name: "Go to departure, 16:40" }));
    const { calendar, instant } = playback.view();
    expect(calendar?.format(instant)).toBe("2027-01-13T16:40");
    go("2027-01-13T23:00");
    expect(screen.getByTestId("walk-now")).toHaveTextContent("Last walk at 16:40");
  });

  it("names the reason when a trip has no route", async () => {
    await open();
    walks.select(2);
    await ready();
    section(2);
    expect(screen.getByText(/1 too far to walk in the planned time/)).toBeInTheDocument();
    go("2027-01-13T10:05");
    expect(screen.getByTestId("walk-now")).toHaveTextContent("Present place unknown");
  });

  it("says why there is no walk and offers another resident", async () => {
    await open();
    walks.select(3);
    await ready();
    const { onAnother, unmount } = section(3);
    expect(screen.getByText("The plan has no trip inside the commune.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Random walker" }));
    expect(onAnother).toHaveBeenCalled();
    unmount();
    // Resident 0 lives in Zürich, which has no walks in this sample.
    section(0);
    expect(screen.getByText(/No walking routes here.*Winterthur/)).toBeInTheDocument();
    go("2027-01-16T08:05");
    expect(screen.getByRole("button", { name: "Random walker" })).toBeDisabled();
  });

  it("shows switch, count and places", async () => {
    await open();
    const onShow = vi.fn();
    const onVisit = vi.fn();
    const onRandom = vi.fn();
    render(<WalkerPanel {...{ walks, population, atlas, onShow, onVisit, onRandom }} shown />);
    expect(screen.getByTestId("walkers-now")).toHaveTextContent("known in a few places");
    act(() => {
      walks.look(WINTERTHUR, TOWN);
    });
    await vi.waitFor(() => {
      expect(screen.getByTestId("walkers-now")).toHaveTextContent("1 on a walk now in Winterthur");
    });
    await userEvent.click(screen.getByRole("checkbox", { name: "Fictional walkers" }));
    expect(onShow).toHaveBeenCalledWith(false);
    await userEvent.click(screen.getByRole("button", { name: /Winterthur.*4 sampled walks/ }));
    expect(onVisit).toHaveBeenCalledWith(expect.objectContaining({ number: COMMUNE }));
    go("2027-01-16T08:05");
    expect(screen.getByRole("button", { name: "Random walker" })).toBeDisabled();
  });

  it("lists outcomes and rules of every commune", async () => {
    await open();
    render(<WalkCoverage walks={walks} atlas={atlas} />);
    const row = screen.getByRole("row", { name: /Winterthur/ });
    expect(
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["4", "1", "1", "0", "800 m", "1 km"]);
    expect(screen.getByText("Each place is drawn once.")).toBeInTheDocument();
  });
});
