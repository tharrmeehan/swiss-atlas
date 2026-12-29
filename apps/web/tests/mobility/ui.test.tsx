import { gzipSync } from "node:zlib";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TransitManifest } from "../../src/domain/contracts";
import { Encoding } from "../../src/features/mobility/encoding";
import { Playback, type TripRef } from "../../src/features/mobility/playback";
import { PlaybackBar } from "../../src/features/mobility/ui/PlaybackBar";
import { StationBoard } from "../../src/features/mobility/ui/StationBoard";
import { TripDetails } from "../../src/features/mobility/ui/TripDetails";
import { catalog } from "../published";
import { encodeFeed, LINE, STOPS } from "./feed";
import { color, line, registry } from "./registry";

const gap = { stops: [0, 1, 2], legs: [LINE.legs[0] ?? null, null] };
const times: [number, number][] = [
  [0, 0],
  [10, 13],
  [20, 20],
];
const file = encodeFeed({
  dayCount: 14,
  stops: STOPS,
  patterns: [LINE, gap],
  trips: [
    { pattern: 0, start: 480, days: [0], times, headsign: "Cestadt" },
    { pattern: 0, start: 1080, days: [0], times, headsign: "Cestadt" },
    { pattern: 0, start: 490, days: [0], times, headsign: "Taxi", onRequest: true },
    { pattern: 1, start: 500, days: [0], times, headsign: "Ausland" },
  ],
});
const manifest: TransitManifest = {
  schemaVersion: "1.0",
  datasetId: "ski.timetable-2027",
  feedVersion: "test",
  timezone: "Europe/Berlin",
  firstDate: "2027-01-04",
  lastDate: "2027-01-17",
  latestMinute: 1440,
  modes: [
    {
      mode: "rail",
      path: "transit-rail.bin",
      trips: 4,
      patterns: 2,
      legs: 3,
      stopPairs: 2,
      stopPairsWithPath: 2,
      headwayTripsExcluded: 0,
      pathDatasetIds: ["bav.schienennetz"],
      pathMethod: "Shortest way.",
      daily: { complete: [3], partial: [1], unmapped: [0], onRequest: [1] },
    },
  ],
};

/** The scheduled line has a colour that needs another text, the one on request has none. */
const encoding = new Encoding(
  "line",
  registry([line("R", { color: color({ background: "#f39200" }) }), line("Q")]),
  "light",
);

let playback: Playback;

beforeEach(async () => {
  vi.stubGlobal("fetch", (url: string) =>
    Promise.resolve(
      url.endsWith("transit.json")
        ? Response.json(manifest)
        : new Response(gzipSync(new Uint8Array(file))),
    ),
  );
  playback = new Playback({ at: "2027-01-04T07:55", autoplay: false, reducedMotion: false });
  playback.start();
  await vi.waitFor(() => {
    expect(playback.view().modes.rail).toBe("ready");
  });
});

afterEach(() => {
  playback.stop();
  vi.unstubAllGlobals();
});

const seek = (hour: number, minute: number) => {
  act(() => {
    const { calendar } = playback.view();
    if (calendar) playback.seek(calendar.at(0, hour, minute));
  });
};

describe("playback bar", () => {
  const bar = () => render(<PlaybackBar playback={playback} shown={new Set(["rail"])} />);

  it("says that the playback is scheduled and estimated without any hover", () => {
    bar();
    expect(screen.getByText(/Scheduled playback/).parentElement).toHaveTextContent(
      "Scheduled playback · estimated positions",
    );
  });

  it("steps, seeks by keyboard and resets", async () => {
    bar();
    const clock = screen.getByTestId("playback-time");
    await userEvent.click(screen.getByRole("button", { name: "Forward 1 minute" }));
    expect(clock).toHaveTextContent("07:56:00");
    screen.getByRole("slider", { name: "Time of day" }).focus();
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{PageUp}");
    expect(clock).toHaveTextContent("08:54:00");
    expect(screen.getByRole("slider")).toHaveAttribute("aria-valuetext", "08:54, 4 January 2027");
    await userEvent.keyboard("{ArrowUp}{ArrowUp}{ArrowDown}");
    expect(clock).toHaveTextContent("08:55:00");
    await userEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(clock).toHaveTextContent("07:55:00");
  });

  it("lets a date be typed through values nobody means", () => {
    bar();
    const field = screen.getByLabelText<HTMLInputElement>("Date");
    // Typing 12 January 2027 over 4 January passes through the years 0002, 0020 and 0202.
    for (const typed of ["0002-01-12", "0020-01-12", "0202-01-12"]) {
      fireEvent.change(field, { target: { value: typed } });
      expect(field.value).toBe(typed);
      expect(screen.queryByRole("alert")).toBeNull();
    }
    fireEvent.change(field, { target: { value: "2027-01-12" } });
    const { calendar, instant } = playback.view();
    expect(calendar?.local(instant)).toMatchObject({ date: "2027-01-12", hour: 7, minute: 55 });
    fireEvent.change(field, { target: { value: "2028-01-12" } });
    fireEvent.blur(field);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The timetable covers 4 January 2027 to 17 January 2027.",
    );
    expect(field.value).toBe("2027-01-12");
  });

  it("does not offer the current time when the timetable does not cover it", async () => {
    bar();
    await vi.waitFor(() => {
      expect(screen.getByRole("button", { name: "Scheduled now" })).toHaveProperty(
        "disabled",
        !playback.view().coversToday,
      );
    });
    // The invented timetable is valid for two weeks in January 2027.
    const today = new Date().toISOString().slice(0, 10);
    expect(playback.view().coversToday).toBe(today >= "2027-01-04" && today <= "2027-01-17");
  });
});

describe("station board", () => {
  const board = (number: number, onSelect: (trip: TripRef) => void = () => undefined) =>
    render(
      <StationBoard playback={playback} number={number} encoding={encoding} onSelect={onSelect} />,
    );
  const lines = () => screen.queryAllByRole("listitem").map((item) => item.textContent);

  it("lists departures from the simulated time and opens one", async () => {
    const onSelect = vi.fn<(trip: TripRef) => void>();
    board(8500001, onSelect);
    expect(lines()).toEqual(["08:00S1Cestadt", "08:10Q9TaxiOnly on request", "08:20S1Ausland"]);
    await userEvent.click(screen.getAllByRole("listitem")[0]?.firstElementChild ?? document.body);
    expect(onSelect.mock.lastCall?.[0]).toMatchObject({ mode: "rail", day: 0 });
  });

  it("shows lines in their colours, and those without one as an outline", () => {
    board(8500001);
    expect(screen.getAllByText("S1")[0]).toHaveStyle({ background: "#f39200", color: "#000000" });
    expect(screen.getByText("Q9")).toHaveAttribute("data-missing", "true");
  });

  it("moves on with the simulated time", () => {
    board(8500001);
    seek(8, 15);
    expect(lines()).toEqual(["08:20S1Ausland"]);
  });

  it("switches to arrivals", async () => {
    board(8500003);
    expect(screen.getByText(/No scheduled departures/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Arrivals" }));
    expect(lines()[0]).toBe("08:20S1from Adorf");
  });

  it("tells a quiet hour from a stop that has no service at all", () => {
    const { unmount } = board(8500001);
    seek(12, 0);
    expect(screen.getByText(/The next one is at 18:00/)).toBeVisible();
    unmount();
    board(8599999);
    expect(screen.getByText(/no entry under the number of this stop/)).toBeVisible();
  });

  it("does not claim that nothing runs where the timetable ends", () => {
    board(8500001);
    act(() => {
      const { calendar } = playback.view();
      if (calendar) playback.seek(calendar.at(13, 20, 0));
    });
    expect(screen.getByText(/The timetable ends before the next one/)).toBeVisible();
    expect(screen.queryByText(/None in the next 24 hours/)).toBeNull();
  });
});

describe("trip details", () => {
  const nothing = () => undefined;
  const show = (trip: number) => {
    const ref: TripRef = { mode: "rail", trip, day: 0 };
    const journey = playback.journey(ref);
    if (!journey) throw new Error("no such trip");
    return render(
      <TripDetails
        playback={playback}
        trip={ref}
        journey={journey}
        atlas={null}
        catalog={catalog}
        encoding={encoding}
        following={false}
        onFollow={nothing}
        onShowRoute={nothing}
        onSelect={nothing}
      />,
    );
  };

  it("follows the journey from before the start to after the end", () => {
    show(0);
    expect(screen.getByText("Has not started. Departs Adorf at 08:00.")).toBeVisible();
    seek(8, 5);
    expect(screen.getByText("Between Adorf and Beheim")).toBeVisible();
    expect(screen.getByText("Next stop").nextElementSibling).toHaveTextContent(
      "BeheimScheduled 08:10",
    );
    seek(8, 11);
    expect(screen.getByText("Standing at Beheim until 08:13")).toBeVisible();
    const here = screen.getAllByRole("listitem").find((item) => item.ariaCurrent === "step");
    expect(here ?? document.body).toHaveTextContent("Beheim");
    seek(8, 30);
    expect(screen.getByText("Completed. Arrived at Cestadt at 08:20.")).toBeVisible();
  });

  it("goes to the departure of a trip that is not running", async () => {
    show(0);
    seek(12, 0);
    await userEvent.click(screen.getByRole("button", { name: "Go to departure, 08:00" }));
    expect(screen.getByText("Between Adorf and Beheim")).toBeVisible();
  });

  it("names its sources and says that the position is estimated", () => {
    show(0);
    expect(screen.getByText("Position").nextElementSibling).toHaveTextContent("Estimated");
    const links = screen.getAllByRole("link").map((link) => link.textContent);
    expect(links).toEqual([
      "Zürcher Verkehrsverbund ZVV and Verkehrsbetriebe Zürich, through Open Data Zürich",
      "Timetable 2027 (GTFS)",
      "Railway network (Schienennetz)",
    ]);
  });

  it("gives the published colours exactly and says what was changed for reading", () => {
    show(0);
    const fact = screen.getByText("Line colour").nextElementSibling;
    expect(fact).toHaveTextContent("#f39200");
    expect(fact).toHaveTextContent("#ffffff");
    expect(fact).toHaveTextContent("Official");
    expect(fact).toHaveTextContent("Shown with another text colour");
  });

  it("explains a hidden vehicle instead of offering to follow it", () => {
    const partial = Array.from({ length: 4 }, (_, trip) => trip).find(
      (trip) => playback.journey({ mode: "rail", trip, day: 0 })?.headsign === "Ausland",
    );
    show(partial ?? -1);
    seek(8, 25);
    expect(screen.getByRole("button", { name: "Follow" })).toBeEnabled();
    seek(8, 35);
    expect(screen.getByRole("button", { name: "Follow" })).toBeDisabled();
    expect(screen.getByText(/No path is known for part of this journey/)).toBeVisible();
    expect(within(document.body).queryByText(/runs only when somebody books/)).toBeNull();
  });
});
