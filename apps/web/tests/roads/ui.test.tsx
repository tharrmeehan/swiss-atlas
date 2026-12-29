import { gzipSync } from "node:zlib";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultRoads, type RoadsState } from "../../src/app/state";
import type { TransitManifest } from "../../src/domain/contracts";
import type { Place, Snapshot } from "../../src/features/mobility/engine/evaluate";
import { Playback } from "../../src/features/mobility/playback";
import { Population } from "../../src/features/population/model";
import { Roads, type RoadStage, type UseClasses } from "../../src/features/roads/model";
import { CarDetails } from "../../src/features/roads/ui/CarDetails";
import { DriveSection } from "../../src/features/roads/ui/DriveSection";
import { RoadDetails } from "../../src/features/roads/ui/RoadDetails";
import { RoadsPanel } from "../../src/features/roads/ui/RoadsPanel";
import { manifest as populationManifest } from "../population/sample";
import { atlas } from "../published";
import { IN_SHARD, populationFile, roadManifest, roadsFile, shardFile, SHARDS } from "./sample";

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

let requested: string[];
let answers: Record<string, () => Response | Promise<Response>>;
let playback: Playback;
let population: Population;
let roads: Roads;
let drawn: { count: number; selected: Place | null };
let painted: UseClasses | null;
let followed: Place[];
const stage: RoadStage = {
  drawCars: (snapshots: readonly Snapshot[], selected) => {
    drawn = { count: snapshots.reduce((sum, { count }) => sum + count, 0), selected };
  },
  paintRoads: (classes) => {
    painted = classes;
  },
  zoom: () => 14,
  follow: (place) => followed.push(place),
};

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  requested = [];
  followed = [];
  drawn = { count: 0, selected: null };
  painted = null;
  answers = {
    "transit.json": () => Response.json(transit),
    "population.json": () =>
      Response.json({
        ...populationManifest,
        householdRecords: 4,
        residentRecords: 5,
        tripRecords: 10,
      }),
    "population.bin": () => zip(populationFile()),
    "roads.json": () => Response.json(roadManifest),
    "roads.bin": () => zip(roadsFile()),
    ...Object.fromEntries(
      SHARDS.map(({ path, startMinute }, index) => [
        path,
        () => zip(shardFile(startMinute, IN_SHARD[index] ?? [])),
      ]),
    ),
  };
  vi.stubGlobal("fetch", async (url: string, { signal }: { signal?: AbortSignal } = {}) => {
    const name = url.split("/").at(-1) ?? "";
    requested.push(name);
    const response = await (answers[name]?.() ?? new Response(null, { status: 404 }));
    signal?.throwIfAborted();
    return response;
  });
  playback = new Playback({ at: "2027-01-13T07:59", autoplay: false, reducedMotion: false });
  population = new Population(playback);
  roads = new Roads(playback, population);
  playback.start();
  population.start();
  roads.start();
  roads.attach(stage);
  await vi.waitFor(() => {
    expect(playback.view().calendar).not.toBeNull();
  });
});

afterEach(() => {
  roads.stop();
  population.stop();
  playback.stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(): Promise<void> {
  roads.show({ open: true, cars: true, use: true });
  roads.open();
  await vi.waitFor(() => {
    expect(roads.view().status).toBe("ready");
  });
}
const known = () =>
  vi.waitFor(() => {
    expect(roads.view().known).toBe(true);
  });
const go = (text: string) => {
  act(() => {
    playback.seek(playback.view().calendar?.parse(text) ?? NaN);
  });
};
const shardsAsked = () => requested.filter((name) => /^roads-/.test(name));

describe("loading drives", () => {
  it("asks for nothing before the view is open, then only for the hours shown", async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requested.filter((name) => name.startsWith("roads"))).toEqual([]);
    await open();
    await known();
    expect(shardsAsked()).toEqual(["roads-00.bin"]);
    expect(roads.view().now).toMatchObject({ driving: 2, missing: 0 });
    // The window of 08:05 reaches back over the edge of two files. The first one is there.
    go("2027-01-13T08:05");
    await vi.waitFor(() => {
      expect(shardsAsked()).toEqual(["roads-00.bin", "roads-08.bin"]);
    });
    await known();
    expect(roads.view().now).toMatchObject({ driving: 0, entries: 4 });
    go("2027-01-13T07:59");
    await known();
    expect(shardsAsked()).toHaveLength(2);
  });

  it("only learns the region until somebody in it is looked at", async () => {
    population.open();
    roads.prepare();
    await vi.waitFor(() => {
      expect(roads.view().manifest).not.toBeNull();
    });
    expect(requested).not.toContain("roads.bin");
    expect(roads.homeOf(1)).toBe("municipality:230");
  });

  it("gives up on hours nobody looks at any more, and asks again later", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const answer = answers["roads-00.bin"]!;
    answers["roads-00.bin"] = async () => {
      await held;
      return answer();
    };
    await open();
    await vi.waitFor(() => {
      expect(roads.view().files["roads-00.bin"]).toBe("loading");
    });
    expect(roads.view()).toMatchObject({ known: false, now: { driving: 2, missing: 2 } });
    go("2027-01-13T16:41");
    await vi.waitFor(() => {
      expect(roads.view()).toMatchObject({ known: true, now: { driving: 2, missing: 0 } });
    });
    release();
    await vi.waitFor(() => {
      expect(roads.view().files["roads-00.bin"]).toBeUndefined();
    });
    go("2027-01-13T07:59");
    await vi.waitFor(() => {
      expect(shardsAsked().filter((name) => name === "roads-00.bin")).toHaveLength(2);
    });
    await known();
    expect(roads.view().now).toMatchObject({ driving: 2, missing: 0 });
  });

  it("keeps the rest when a part of the day is missing, and can load it again", async () => {
    const answer = answers["roads-00.bin"]!;
    answers["roads-00.bin"] = () => new Response(null, { status: 503 });
    await open();
    await vi.waitFor(() => {
      expect(roads.view().files["roads-00.bin"]).toBe("failed");
    });
    // Nobody drives by as far as anybody knows, which is not the same as nobody.
    expect(roads.view()).toMatchObject({ known: false, now: { missing: 2 } });
    expect(painted).toBeNull();
    go("2027-01-13T16:41");
    await known();
    answers["roads-00.bin"] = answer;
    roads.retry();
    go("2027-01-13T07:59");
    await vi.waitFor(() => {
      expect(roads.view()).toMatchObject({ known: true, now: { driving: 2, missing: 0 } });
    });
  });

  it("fails as a whole when the drives belong to another population", async () => {
    answers["roads.bin"] = () => zip(roadsFile({ population: "other" }));
    roads.open();
    await vi.waitFor(() => {
      expect(roads.view().status).toBe("failed");
    });
    answers["roads.bin"] = () => zip(roadsFile());
    roads.retry();
    await vi.waitFor(() => {
      expect(roads.view().status).toBe("ready");
    });
  });
});

describe("what the map gets", () => {
  it("draws cars and colours roads by direction", async () => {
    await open();
    await known();
    await vi.waitFor(() => {
      expect(drawn.count).toBe(2);
    });
    // Two cars on segment 0 going forwards.
    expect(painted?.get(0)).toEqual([2, 0]);
    expect(painted?.has(4)).toBe(false);
    roads.show({ open: true, cars: false, use: false });
    await vi.waitFor(() => {
      expect(drawn.count).toBe(0);
      expect(painted).toBeNull();
    });
  });

  it("shows a selected car also while cars are hidden, and stops following a parked one", async () => {
    await open();
    await known();
    roads.show({ open: true, cars: false, use: false });
    roads.select(1);
    roads.follow(true);
    await vi.waitFor(() => {
      expect(drawn).toMatchObject({ count: 0 });
      expect(drawn.selected).not.toBeNull();
      expect(followed.length).toBeGreaterThan(0);
    });
    go("2027-01-13T12:00");
    await vi.waitFor(() => {
      expect(roads.view().now?.driving).toBe(0);
    });
    const before = followed.length;
    playback.redraw();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(followed).toHaveLength(before);
    expect(drawn.selected).not.toBeNull();
  });

  it("goes on counting while nothing is drawn", async () => {
    await open();
    await known();
    roads.show({ open: true, cars: false, use: false });
    await vi.waitFor(() => {
      expect(drawn.count).toBe(0);
    });
    expect(roads.view()).toMatchObject({ closed: null, now: { driving: 2, entries: 2 } });
    expect(roads.another(playback.view().instant)).not.toBeNull();
  });

  it("collapses the queue of the second run into a number", async () => {
    await open();
    await known();
    act(() => {
      playback.seek((playback.view().calendar?.parse("2027-01-13T07:59") ?? 0) + 40_000);
    });
    roads.setRun("limited");
    await vi.waitFor(() => {
      expect(roads.view().queues).toEqual([{ edge: 0, cars: 1 }]);
    });
    expect(drawn.count).toBe(1);
    expect(roads.view().now).toMatchObject({ driving: 2, queueing: 1 });
    roads.setRun("free");
    await vi.waitFor(() => {
      expect(roads.view().queues).toEqual([]);
    });
  });
});

describe("the panel", () => {
  const panel = (state: Partial<RoadsState> = {}, onChange = vi.fn()) =>
    render(
      <RoadsPanel
        roads={roads}
        population={population}
        state={{ ...defaultRoads, open: true, ...state }}
        theme="light"
        zoom={9}
        region="Winterthur"
        onChange={onChange}
        onFollowDriver={vi.fn()}
        onVisit={vi.fn()}
        onExplain={vi.fn()}
      />,
    );

  it("says what is counted, and that it is no traffic", async () => {
    await open();
    await known();
    const onChange = vi.fn();
    panel({}, onChange);
    const now = screen.getByTestId("cars-now");
    expect(now).toHaveTextContent("Cars on the road2");
    expect(screen.getByText(/not real traffic/)).toBeInTheDocument();
    expect(screen.getByText("Zoom in to see single cars")).toBeInTheDocument();
    expect(screen.getByTestId("comparison")).toHaveTextContent("Longest wait20 s");
    await userEvent.click(screen.getByRole("radio", { name: "Limit at the test tunnel" }));
    expect(onChange).toHaveBeenCalledWith({ run: "limited" });
  });

  it("offers no second run when there is none", async () => {
    answers["roads.json"] = () => Response.json({ ...roadManifest, comparison: null });
    await open();
    roads.setRun("limited");
    expect(roads.view().run).toBe("free");
    panel();
    expect(screen.queryByRole("radio")).toBeNull();
  });

  it("explains weekends, other regions and missing files", async () => {
    answers["roads-00.bin"] = () => new Response(null, { status: 404 });
    await open();
    panel();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "part of the day could not be loaded",
    );
    act(() => {
      roads.look([7.3, 46.8, 7.6, 47], 11);
    });
    expect(screen.getByTestId("roads-outside")).toHaveTextContent(
      "Roads mapped · No simulated trips for this area.",
    );
    answers["roads-00.bin"] = () => zip(shardFile(0, IN_SHARD[0] ?? []));
    act(() => {
      roads.retry();
    });
    await vi.waitFor(() => {
      expect(drawn.count).toBe(2);
    });
    go("2027-01-16T07:59");
    expect(await screen.findByText(/Nobody drives/)).toBeInTheDocument();
    // The cars of the last weekday must not stay behind.
    await vi.waitFor(() => {
      expect(drawn.count).toBe(0);
    });
    expect(roads.pick(0, 0, Infinity)).toBeNull();
    await vi.waitFor(() => {
      expect(roads.view().now).toBeNull();
      expect(screen.getByRole("button", { name: "Follow a driver" })).toBeDisabled();
    });
  });
});

describe("inspectors", () => {
  const car = (number: number, change: Partial<Parameters<typeof CarDetails>[0]> = {}) =>
    render(
      <CarDetails
        roads={roads}
        population={population}
        playback={playback}
        car={number}
        atlas={atlas}
        following={false}
        onFollow={vi.fn()}
        onShowRoute={vi.fn()}
        onSelectPerson={vi.fn()}
        {...change}
      />,
    );
  const status = () => screen.getByTestId("car-now");

  it("goes through the day of a car that two members of a household share", async () => {
    await open();
    await known();
    roads.select(0);
    const onSelectPerson = vi.fn();
    car(0, { onSelectPerson });
    expect(status()).toHaveAttribute("data-state", "driving");
    await userEvent.click(screen.getByRole("button", { name: "Synth-000001" }));
    expect(onSelectPerson).toHaveBeenCalledWith(1);
    const drives = within(screen.getAllByRole("list")[0]!).getAllByRole("button");
    expect(drives.map((button) => button.querySelector("time")?.textContent)).toEqual([
      "07:59",
      "16:40",
      "17:00",
      "18:20",
    ]);
    // The minute of the arrival is not part of the drive any more.
    go("2027-01-13T08:01");
    await vi.waitFor(() => {
      expect(status()).toHaveAttribute("data-state", "early");
    });
    expect(status()).toHaveTextContent("Waits in Winterthur until 08:09");
    await userEvent.click(screen.getByRole("button", { name: "Return trip, 16:40" }));
    await vi.waitFor(() => {
      expect(status()).toHaveAttribute("data-state", "driving");
    });
    expect(screen.getByRole("button", { name: "Way there, 07:59" })).toBeEnabled();
    // The evening belongs to the other member.
    await userEvent.click(screen.getByRole("button", { name: /^17:00/ }));
    expect(await screen.findByRole("button", { name: "Synth-000002" })).toBeInTheDocument();
    go("2027-01-13T23:00");
    await vi.waitFor(() => {
      expect(status()).toHaveAttribute("data-state", "parked");
    });
  });

  it("does not call an unknown position zero", async () => {
    answers["roads-00.bin"] = () => new Response(null, { status: 503 });
    await open();
    await vi.waitFor(() => {
      expect(roads.view().files["roads-00.bin"]).toBe("failed");
    });
    car(0);
    expect(status()).toHaveAttribute("data-state", "unknown");
    expect(status()).not.toHaveTextContent("0 km");
    expect(screen.queryByRole("progressbar")).toBeNull();
    act(() => {
      roads.setRun("limited");
    });
    render(
      <RoadsPanel
        roads={roads}
        population={population}
        state={{ ...defaultRoads, open: true, run: "limited" }}
        theme="light"
        zoom={12}
        region="Winterthur"
        onChange={vi.fn()}
        onFollowDriver={vi.fn()}
        onVisit={vi.fn()}
        onExplain={vi.fn()}
      />,
    );
    const now = screen.getByTestId("cars-now");
    expect(now).toHaveTextContent("Waiting at the test tunnelNot loaded");
    expect(now).toHaveTextContent("Vehicle-km in 15 minNot loaded");
  });

  it("shows the additional time of the second run", async () => {
    await open();
    await known();
    car(1);
    expect(screen.getByTestId("extra-time")).toHaveTextContent("20 s longer with the limit");
    act(() => {
      roads.setRun("limited");
      playback.seek((playback.view().calendar?.parse("2027-01-13T07:59") ?? 0) + 40_000);
    });
    await vi.waitFor(() => {
      expect(status()).toHaveTextContent("Waiting at the test tunnel");
    });
  });

  it("tells directions of a road apart and never invents a limit", async () => {
    await open();
    await known();
    const onTurn = vi.fn();
    const view = render(<RoadDetails roads={roads} playback={playback} edge={0} onTurn={onTurn} />);
    const use = () => screen.getByTestId("road-use");
    expect(use()).toHaveTextContent("On this piece now2 simulated cars");
    expect(use()).toHaveTextContent("Speed limit50 km/h");
    expect(use()).toHaveTextContent("Piece11/0-3");
    expect(screen.getByText(/Towards the east/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show the other direction" }));
    expect(onTurn).toHaveBeenCalledWith(1);
    view.rerender(<RoadDetails roads={roads} playback={playback} edge={1} onTurn={onTurn} />);
    expect(use()).toHaveTextContent("Entries in the last 15 min0");
    expect(use()).toHaveTextContent("Piece11/3-0");
    // Segment 2 may only be driven one way, and has no mapped limit.
    view.rerender(<RoadDetails roads={roads} playback={playback} edge={4} onTurn={onTurn} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(use()).toHaveTextContent("Speed limitNot mapped");
    go("2027-01-16T07:59");
    await vi.waitFor(() => {
      expect(use()).toHaveTextContent("On this piece nowNo model for this day");
    });
  });

  it("agrees with the resident, whose other trips keep their reason", async () => {
    await open();
    await known();
    const person = (number: number) => population.person(number)!;
    const onShowCar = vi.fn();
    const section = (number: number) => (
      <DriveSection
        roads={roads}
        playback={playback}
        person={person(number)}
        onShowCar={onShowCar}
      />
    );
    const view = render(section(1));
    expect(screen.getByTestId("drive-now")).toHaveAttribute("data-state", "driving");
    await userEvent.click(screen.getByRole("button", { name: "Show car 0000" }));
    expect(onShowCar).toHaveBeenCalledWith(0);
    view.rerender(section(4));
    expect(screen.getByText("No trip of this plan is driven.")).toBeInTheDocument();
    expect(screen.getByText(/2 × on foot/)).toBeInTheDocument();
  });

  it("picks a driver under way, then another one, and offers the next departure at night", async () => {
    await open();
    await known();
    const now = playback.view().instant;
    const first = roads.another(now);
    roads.select(first);
    const second = roads.another(now);
    expect(new Set([first, second])).toEqual(new Set([0, 1]));
    go("2027-01-13T23:30");
    expect(roads.another(playback.view().instant)).not.toBeNull();
    go("2027-01-16T12:00");
    expect(roads.another(playback.view().instant)).toBeNull();
  });
});
