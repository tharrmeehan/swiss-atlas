import { gzipSync } from "node:zlib";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultRoads } from "../../src/app/state";
import { unpack } from "../../src/domain/container";
import type { TransitManifest } from "../../src/domain/contracts";
import type { Place } from "../../src/features/mobility/engine/evaluate";
import { Playback } from "../../src/features/mobility/playback";
import { Population } from "../../src/features/population/model";
import type { Frame } from "../../src/features/roads/engine/fleet";
import { FleetHost } from "../../src/features/roads/engine/host";
import { Roads, type RoadClasses, type RoadStage } from "../../src/features/roads/model";
import { CarDetails } from "../../src/features/roads/ui/CarDetails";
import { DriveSection } from "../../src/features/roads/ui/DriveSection";
import { RoadDetails } from "../../src/features/roads/ui/RoadDetails";
import { RoadsPanel } from "../../src/features/roads/ui/RoadsPanel";
import { manifest as populationManifest } from "../population/sample";
import { atlas } from "../published";
import {
  carsFile,
  delaysFile,
  DRIVER,
  HOURS,
  networkFile,
  OUTSIDER,
  PARTNER,
  peopleFile,
  populationFile,
  roadManifest,
  useFile,
} from "./sample";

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
const MODEL_DAY = "2027-01-13";

let requested: string[];
let answers: Record<string, (init: RequestInit) => Response>;
let playback: Playback;
let population: Population;
let roads: Roads;
let crowd: Frame | null;
let car: Place | null;
let painted: RoadClasses | null;
let followed: Place[];
const stage: RoadStage = {
  drawCrowd: (frame) => {
    crowd = frame;
  },
  drawCar: (place) => {
    car = place;
  },
  paintRoads: (classes) => {
    painted = classes;
  },
  zoom: () => 14,
  follow: (place) => followed.push(place),
};

/** The worker without its thread. */
const inPlace = () => {
  const host = new FleetHost(async (path) => {
    const response = await fetch(path);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return unpack(response);
  });
  return Object.assign(host, { close: () => undefined });
};

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  requested = [];
  followed = [];
  [crowd, car, painted] = [null, null, null];
  answers = {
    "transit.json": () => Response.json(transit),
    "population.json": () =>
      Response.json({
        ...populationManifest,
        householdRecords: 2,
        residentRecords: 3,
        tripRecords: 6,
      }),
    "population.bin": () => zip(populationFile()),
    "full.json": () => Response.json(roadManifest),
    "network.bin": () => zip(networkFile()),
    "delays.bin": () => zip(delaysFile()),
    "people.bin": ({ headers }) => {
      const [, from, to] = /bytes=(\d+)-(\d+)/.exec(
        (headers as Record<string, string>).Range ?? "",
      )!;
      return new Response(peopleFile.subarray(Number(from), Number(to) + 1), { status: 206 });
    },
    ...Object.fromEntries(
      Object.keys(HOURS).flatMap((hour) => [
        [`cars-${hour}.bin`, () => zip(carsFile(Number(hour)))],
        [`use-${hour}.bin`, () => zip(useFile(Number(hour)))],
      ]),
    ),
  };
  vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
    const name = url.split("/").at(-1) ?? "";
    requested.push(name);
    return Promise.resolve(answers[name]?.(init) ?? new Response(null, { status: 404 }));
  });
  playback = new Playback({ at: `${MODEL_DAY}T16:40`, autoplay: false, reducedMotion: false });
  population = new Population(playback);
  roads = new Roads(playback, population, inPlace);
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
  roads.show({ open: true, cars: true, measure: "use" });
  roads.open();
  await vi.waitFor(() => {
    expect(roads.view()).toMatchObject({ status: "ready", known: true });
  });
}
const go = (text: string, seconds = 0) => {
  act(() => {
    playback.seek((playback.view().calendar?.parse(text) ?? NaN) + seconds * 1000);
  });
};
const now = (expected: object | null) =>
  vi.waitFor(() => {
    if (expected === null) expect(roads.view().now).toBeNull();
    else expect(roads.view().now).toMatchObject(expected);
  });
const hoursAsked = () => requested.filter((name) => name.startsWith("cars-"));

describe("loading cars", () => {
  it("asks for nothing before the view is open, then only for the hour shown", async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requested).not.toContain("full.json");
    await open();
    expect(hoursAsked()).toEqual(["cars-16.bin"]);
    // 16:40:00 sees the outsider leave. The driver leaves five seconds later.
    await now({ driving: 1, waiting: 0 });
    go(`${MODEL_DAY}T07:59`);
    await now({ driving: 0 });
    go(`${MODEL_DAY}T08:01`);
    await now({ driving: 2 });
    go(`${MODEL_DAY}T07:59`);
    await now({ driving: 0 });
    expect(hoursAsked()).toEqual(["cars-16.bin", "cars-7.bin", "cars-8.bin"]);
  });

  it("draws the cars of the shown run, and nobody without them", async () => {
    await open();
    go(`${MODEL_DAY}T08:02`, 10);
    await now({ driving: 2, waiting: 1 });
    await vi.waitFor(() => {
      expect(crowd?.count).toBe(2);
    });
    roads.setRun("free");
    // Without the jam, one of them is there already.
    await now({ driving: 1, waiting: 0 });
    roads.show({ open: true, cars: false, measure: "use" });
    await vi.waitFor(() => {
      expect(crowd).toBeNull();
    });
    // They still count.
    await now({ driving: 1 });
  });

  it("colours roads by use or waiting, and only where it knows", async () => {
    await open();
    await vi.waitFor(() => {
      expect(painted).not.toBeNull();
    });
    const classes = () =>
      Array.from(painted!.segment, (id, row) => [
        id,
        painted!.forward[row],
        painted!.backward[row],
      ]);
    expect(classes()).toEqual([
      [0, 2, 0],
      [1, 1, 0],
    ]);
    go(`${MODEL_DAY}T08:02`);
    roads.show({ open: true, cars: true, measure: "wait" });
    await vi.waitFor(() => {
      expect(classes()).toEqual([[1, 1, 0]]);
    });
    roads.show({ open: true, cars: true, measure: null });
    await vi.waitFor(() => {
      expect(painted).toBeNull();
    });
  });

  it("says that nobody drives on a weekend, and forgets the cars", async () => {
    await open();
    await now({ driving: 1 });
    go("2027-01-16T16:40");
    await now(null);
    expect(roads.view()).toMatchObject({ closed: "weekend", known: false });
    expect(crowd).toBeNull();
  });

  it("shows zero and clears the map in an hour without any drives", async () => {
    await open();
    await now({ driving: 1 });
    await vi.waitFor(() => {
      expect(painted).not.toBeNull();
    });
    go(`${MODEL_DAY}T01:30`);
    await now({ driving: 0, waiting: 0 });
    expect(roads.view()).toMatchObject({ known: true, closed: null });
    expect(crowd).toBeNull();
    expect(painted).toBeNull();
  });

  it("keeps an hour that fails unknown until it is asked for again", async () => {
    const good = answers["cars-7.bin"]!;
    answers["cars-7.bin"] = () => new Response(null, { status: 500 });
    await open();
    go(`${MODEL_DAY}T07:59`);
    await vi.waitFor(() => {
      expect(roads.view().hours[7]).toBe("failed");
    });
    expect(roads.view()).toMatchObject({ known: false, now: null });
    answers["cars-7.bin"] = good;
    roads.retry();
    await vi.waitFor(() => {
      expect(roads.view().known).toBe(true);
    });
  });

  it("knows when this copy has no cars", async () => {
    delete answers["full.json"];
    roads.open();
    await vi.waitFor(() => {
      expect(roads.view().status).toBe("absent");
    });
    // Some hosts send their start page instead.
    expect(console.error).not.toHaveBeenCalled();
  });

  it("refuses cars of another population", async () => {
    answers["full.json"] = () =>
      Response.json({ ...roadManifest, populationBuildId: "somethingelse" });
    roads.open();
    await vi.waitFor(() => {
      expect(roads.view().status).toBe("failed");
    });
  });
});

describe("drivers", () => {
  const person = async (number: number) => {
    await vi.waitFor(() => {
      expect(population.person(number)?.driven).not.toBeNull();
      expect(population.person(number)).not.toBeNull();
    });
    return population.person(number)!;
  };

  it("are found among everybody, also outside the sample on the map", async () => {
    await open();
    const outsider = await person(OUTSIDER);
    expect(outsider).toMatchObject({ sampled: null, householdSize: 1, driven: [true, true] });
    const partner = await person(PARTNER);
    expect(partner).toMatchObject({ sampled: 2, household: [DRIVER, PARTNER] });
    expect(requested.filter((name) => name === "people.bin")).toHaveLength(1);
    expect(population.person(4)).toBeNull();
  });

  it("are drawn, followed, and left alone after their arrival", async () => {
    await open();
    await person(DRIVER);
    roads.select(DRIVER);
    roads.follow(true);
    go(`${MODEL_DAY}T16:41`);
    await vi.waitFor(() => {
      expect(car).not.toBeNull();
      expect(followed.length).toBeGreaterThan(0);
    });
    go(`${MODEL_DAY}T16:55`);
    await vi.waitFor(() => {
      expect(roads.view().known).toBe(true);
    });
    followed = [];
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(followed).toEqual([]);
    expect(car).not.toBeNull();
  });

  it("can be picked from the map, or by chance", async () => {
    await open();
    go(`${MODEL_DAY}T16:41`);
    await vi.waitFor(() => {
      expect(crowd?.count).toBe(1);
      expect(crowd?.person[0]).toBe(DRIVER);
    });
    const [x, y] = [crowd!.places[2]!, crowd!.places[3]!];
    expect(roads.pick(x, y, 1e-6)).toBe(DRIVER);
    expect(roads.pick(x + 1, y, 1e-6)).toBeNull();
    go(`${MODEL_DAY}T08:01`);
    await now({ driving: 2 });
    const chosen = await roads.another(playback.view().instant);
    expect([DRIVER, OUTSIDER]).toContain(chosen);
  });
});

function Car({ driver, trip = 0 }: { driver: number; trip?: number }) {
  const person = population.person(driver);
  return (
    <CarDetails
      roads={roads}
      population={population}
      playback={playback}
      driver={driver}
      person={person}
      planned={person && (roads.drivesOf(person)?.[trip] ?? null)}
      drive={roads.drive(driver, trip)}
      atlas={atlas}
      following={false}
      onFollow={() => undefined}
      onShowRoute={() => undefined}
      onSelectPerson={() => undefined}
    />
  );
}

describe("what is said", () => {
  const ready = async (driver: number, time: string) => {
    await open();
    go(`${MODEL_DAY}T${time}`);
    await vi.waitFor(() => {
      expect(population.person(driver)?.driven).toBeTruthy();
    });
    roads.select(driver);
    await vi.waitFor(() => {
      expect(roads.drive(driver, 0)).not.toBeNull();
    });
  };

  it("about a car in a jam: place, plan, delay and route", async () => {
    await ready(DRIVER, "08:01");
    render(<Car driver={DRIVER} />);
    const status = screen.getByTestId("car-now");
    // Half of the first road and two thirds of the second one.
    expect(status).toHaveTextContent("Driving, 1.2 km of 1.8 km");
    go(`${MODEL_DAY}T08:01`, 40);
    expect(status.dataset.state).toBe("queue");
    expect(status).toHaveTextContent("Waiting in a jam");
    expect(screen.getByText("07:59 to 08:09")).toBeInTheDocument();
    expect(screen.getByTestId("extra-time")).toHaveTextContent(/^\d+ s$/);
    expect(screen.getByText("Route in words, 2 roads")).toBeInTheDocument();
    go(`${MODEL_DAY}T08:07`);
    expect(status).toHaveTextContent("Waits in Winterthur until 08:09, as planned");
  });

  it("about a car that is late", async () => {
    await ready(OUTSIDER, "08:03");
    render(<Car driver={OUTSIDER} />);
    // The plan ends at 08:01.
    expect(screen.getByTestId("car-now").dataset.state).not.toBe("early");
    expect(screen.getByText(/later than planned/)).toBeInTheDocument();
  });

  it("about a resident who drives", async () => {
    await ready(DRIVER, "08:01");
    render(
      <DriveSection
        roads={roads}
        playback={playback}
        person={population.person(DRIVER)!}
        onShowCar={() => undefined}
      />,
    );
    expect(screen.getByText(/07:59 to 08:09/)).toHaveTextContent("with jams");
    expect(screen.getByRole("button", { name: "Show the simulated car" })).toBeEnabled();
  });

  it("about a road, with the count of the station there", async () => {
    await open();
    const { rerender } = render(
      <RoadDetails roads={roads} playback={playback} edge={2} onTurn={() => undefined} />,
    );
    const use = await screen.findByTestId("road-use");
    expect(within(use).getByText("Cars from 16:00 to 17:00")).toBeInTheDocument();
    expect(use).toHaveTextContent("0.4% of the 500");
    expect(use).toHaveTextContent("Average wait at its end nowNone");
    expect(screen.queryByTestId("station")).toBeNull();
    rerender(<RoadDetails roads={roads} playback={playback} edge={7} onTurn={() => undefined} />);
    const station = await screen.findByTestId("station");
    expect(station).toHaveTextContent("50’000 cars".replace("’", "'"));
    expect(station).toHaveTextContent("72% of the count");
    // Nobody may drive against it, so there is no other direction to offer.
    expect(screen.queryByRole("button", { name: /other direction/ })).toBeNull();
  });

  it("in the panel: size of the model, state of the roads, and the counts", async () => {
    await open();
    await now({ driving: 1 });
    const onChange = vi.fn();
    render(
      <RoadsPanel
        roads={roads}
        population={population}
        state={{ ...defaultRoads, open: true }}
        theme="light"
        onChange={onChange}
        onFollowDriver={() => undefined}
        onVisit={() => undefined}
        onExplain={() => undefined}
      />,
    );
    expect(screen.getByTestId("cars-now")).toHaveTextContent("Cars on the road1Waiting in jams0");
    expect(screen.getByTestId("count-comparison")).toHaveTextContent("72% of the cars counted");
    await userEvent.click(screen.getByRole("radio", { name: "Waiting in jams" }));
    expect(onChange).toHaveBeenCalledWith({ measure: "wait" });
    await userEvent.click(screen.getByRole("radio", { name: "Free roads" }));
    expect(onChange).toHaveBeenCalledWith({ run: "free" });
  });
});
