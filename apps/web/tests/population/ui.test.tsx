import { setImmediate } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultPopulation, type PopulationState } from "../../src/app/state";
import type { Entity, TransitManifest } from "../../src/domain/contracts";
import { palettes } from "../../src/features/map/palette";
import { Playback } from "../../src/features/mobility/playback";
import { Population } from "../../src/features/population/model";
import { ModelDialog } from "../../src/features/population/ui/ModelDialog";
import { PersonDetails } from "../../src/features/population/ui/PersonDetails";
import { PopulationPanel } from "../../src/features/population/ui/PopulationPanel";
import { TerritoryPopulation } from "../../src/features/population/ui/TerritoryPopulation";
import { atlas, catalog, entity } from "../published";
import {
  BUILD,
  COMMUNES,
  EDUCATION,
  encodeSample,
  HOME,
  manifest,
  UNNAMED_ZURICH,
  WORK,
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
const [ZURICH, WINTERTHUR] = [0, 1];
const file = (build = BUILD) =>
  gzipSync(
    new Uint8Array(
      encodeSample(
        [
          {
            zone: WINTERTHUR,
            weight: 50_000,
            people: [
              {
                role: 4,
                trips: [
                  [450, 30, ZURICH, WORK, WORK],
                  [1050, 30, WINTERTHUR, HOME, WORK],
                ],
              },
              {
                age: 0,
                role: 1,
                trips: [
                  [460, 10, WINTERTHUR, EDUCATION, EDUCATION],
                  [700, 10, WINTERTHUR, HOME, EDUCATION],
                ],
              },
            ],
          },
          { zone: ZURICH, weight: 40_000, people: [{}] },
          {
            zone: 2,
            weight: 60_000,
            people: [
              {
                trips: [
                  [400, 60, UNNAMED_ZURICH, WORK, WORK],
                  [1000, 60, 2, HOME, WORK],
                ],
              },
            ],
          },
        ],
        build,
      ),
    ),
  );

let requested: string[];
let answer: (name: string) => Response;
let playback: Playback;
let population: Population;

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  requested = [];
  answer = (name) => (name === "population.json" ? Response.json(manifest) : new Response(file()));
  vi.stubGlobal("fetch", (url: string) => {
    const name = url.split("/").at(-1) ?? "";
    if (name === "transit.json") return Promise.resolve(Response.json(transit));
    requested.push(name);
    return Promise.resolve(answer(name));
  });
  playback = new Playback({ at: "2027-01-13T08:10", autoplay: false, reducedMotion: false });
  population = new Population(playback);
  playback.start();
  population.start();
  population.setAtlas(atlas);
  await vi.waitFor(() => {
    expect(playback.view().calendar).not.toBeNull();
  });
});

afterEach(() => {
  population.stop();
  playback.stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ready = () =>
  vi.waitFor(() => {
    expect(population.view().status).toBe("ready");
  });
const go = (text: string) => {
  const { calendar } = playback.view();
  act(() => {
    playback.seek(calendar?.parse(text) ?? NaN);
  });
};

describe("population model", () => {
  it("loads nothing before it is opened, and each file once", async () => {
    expect(requested).toEqual([]);
    population.show("present");
    population.open();
    await ready();
    population.show("work");
    expect(requested).toEqual(["population.json", "population.bin"]);
  });

  it("follows the playback clock and has no state on days without a model", async () => {
    population.open();
    await ready();
    expect(population.view()).toMatchObject({ day: { minute: 490 }, presence: { minute: 490 } });
    go("2027-01-16T08:10");
    expect(population.view()).toMatchObject({ day: { reason: "weekend" }, presence: null });
    population.goToModelDay();
    expect(playback.view().calendar?.format(playback.view().instant)).toBe("2027-01-15T08:10");
    go("2027-01-06T08:10");
    expect(population.view().day).toMatchObject({ reason: "holiday" });
  });

  it("keeps the same presence within a minute, so that nothing is drawn again", async () => {
    population.open();
    await ready();
    const before = population.view().presence;
    act(() => {
      playback.step(20_000);
    });
    expect(population.view().presence).toBe(before);
    act(() => {
      playback.step(40_000);
    });
    expect(population.view().presence).not.toBe(before);
  });

  it("tells the map a class per commune, and clears it when closed", async () => {
    const stage = {
      colourCommunes: vi.fn<(classes: ReadonlyMap<string, number> | null) => void>(),
    };
    population.attach(stage);
    expect(stage.colourCommunes).toHaveBeenLastCalledWith(null);
    population.show("change");
    await ready();
    const classes = stage.colourCommunes.mock.lastCall?.[0];
    // Exactly half of the residents are away: the class from -50 percent on.
    expect(classes?.get("municipality:230")).toBe(1);
    expect(classes?.get("municipality:261")).toBe(6);
    go("2027-01-16T08:10");
    expect(stage.colourCommunes).toHaveBeenLastCalledWith(null);
    population.show("residents");
    expect(stage.colourCommunes.mock.lastCall?.[0]?.size).toBe(COMMUNES.length);
    population.show(null);
    expect(stage.colourCommunes).toHaveBeenLastCalledWith(null);
  });

  it("suspends evaluation while closed and reopens at the current time", async () => {
    population.show("work");
    await ready();
    population.show(null);
    const before = population.view().presence;
    go("2027-01-13T17:40");
    expect(population.view().presence).toBe(before);
    population.show("work");
    expect(population.view().presence?.minute).toBe(1060);
  });

  it("paints resident density even without a timetable", async () => {
    const withoutClock = new Playback({ at: undefined, autoplay: false, reducedMotion: false });
    const homes = new Population(withoutClock);
    const stage = {
      colourCommunes: vi.fn<(classes: ReadonlyMap<string, number> | null) => void>(),
    };
    homes.attach(stage);
    homes.setAtlas(atlas);
    homes.show("residents");
    await vi.waitFor(() => {
      expect(stage.colourCommunes.mock.lastCall?.[0]?.size).toBe(3);
    });
    homes.stop();
  });

  it("does not let an aborted load replace a new build", async () => {
    const original = fetch;
    const requests: AbortSignal[] = [];
    vi.stubGlobal("fetch", async (_url: string, { signal }: RequestInit) => {
      if (signal) requests.push(signal);
      await setImmediate();
      return Response.json({ ...manifest, buildId: "stale" });
    });
    population.show("present");
    population.stop();
    vi.stubGlobal("fetch", original);
    population.start();
    population.show("present");
    await ready();
    expect(requests[0]?.aborted).toBe(true);
    expect(population.loaded?.records.buildId).toBe(BUILD);
  });

  it("refuses records of another build, and recovers when asked again", async () => {
    answer = (name) =>
      name === "population.json" ? Response.json(manifest) : new Response(file("other"));
    population.open();
    await vi.waitFor(() => {
      expect(population.view().status).toBe("failed");
    });
    expect(population.loaded).toBeNull();
    answer = (name) =>
      name === "population.json" ? Response.json(manifest) : new Response(file());
    population.open();
    await ready();
  });
});

describe("PopulationPanel", () => {
  const show = (change: Partial<PopulationState> = {}) => {
    const onChange = vi.fn();
    render(
      <PopulationPanel
        population={population}
        state={{ ...defaultPopulation, open: true, ...change }}
        theme="light"
        onChange={onChange}
        onExplain={() => undefined}
      />,
    );
    return onChange;
  };

  it("names the moment, says that nobody is real, and counts everybody once", async () => {
    population.open();
    await ready();
    show();
    expect(screen.getByText(/None of them exists/)).toBeVisible();
    expect(screen.getByTestId("model-day")).toHaveTextContent("Modelled weekday, 08:10");
    const now = screen.getByRole("figure", { name: "What the fictional residents do now" });
    const counts = within(now)
      .getAllByRole("definition")
      .map((item) => item.textContent);
    expect(counts).toEqual(["40 20%", "110 55%", "50 25%", "0 0%", "0 0%", "0 0%"]);
    expect(screen.getByText(/200 estimated residents, calculated from 4 records/)).toBeVisible();
    expect(screen.getByText(/Test extract/)).toBeVisible();
  });

  it("explains a day without a model and leads to one", async () => {
    population.open();
    await ready();
    show();
    go("2027-01-10T08:10");
    expect(screen.getByTestId("model-day")).toHaveTextContent("No model for Saturdays and Sundays");
    expect(screen.queryByRole("figure")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Go to the next modelled day" }));
    expect(screen.getByTestId("model-day")).toHaveTextContent("Modelled weekday, 08:10");
  });

  it("offers measures, purposes and vehicles", async () => {
    const onChange = show();
    await userEvent.click(screen.getByRole("radio", { name: "At work" }));
    expect(onChange).toHaveBeenLastCalledWith({ measure: "work" });
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Purpose" }), "Leisure");
    expect(onChange).toHaveBeenLastCalledWith({ flows: "leisure" });
    await userEvent.click(screen.getByRole("checkbox", { name: "Scheduled vehicles" }));
    expect(onChange).toHaveBeenLastCalledWith({ vehicles: true });
  });

  it("says when the population is missing and loads it again", async () => {
    answer = () => new Response(null, { status: 503 });
    population.open();
    show();
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be loaded");
    answer = (name) =>
      name === "population.json" ? Response.json(manifest) : new Response(file());
    await userEvent.click(screen.getByRole("button", { name: "Load again" }));
    await ready();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("TerritoryPopulation", () => {
  const show = async (id: string) => {
    population.open();
    await ready();
    const onSelect = vi.fn<(entity: Entity) => void>();
    const onSelectPerson = vi.fn<(person: number) => void>();
    render(
      <TerritoryPopulation
        population={population}
        entity={entity(id)}
        atlas={atlas}
        colors={palettes.light}
        onSelect={onSelect}
        onSelectPerson={onSelectPerson}
      />,
    );
    return { onSelect, onSelectPerson };
  };
  const fact = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling;

  it("keeps published, modelled and present people apart", async () => {
    await show("municipality:230");
    expect(fact("Present now")).toHaveTextContent(/^5050% fewer than live here/);
    expect(fact("Published")).toHaveTextContent(/^100 residentsin 50 private households/);
    expect(fact("Modelled")).toHaveTextContent(/^100 residentscalculated from 2 fictional/);
    expect(screen.getByText(/Modelled: 50 households from 1 record\./)).toHaveTextContent(
      "Residents under 15: 50",
    );
    expect(screen.queryByRole("button", { name: "Show others" })).not.toBeInTheDocument();
  });

  it("lists trips of the hour with their other end", async () => {
    const { onSelect } = await show("municipality:230");
    go("2027-01-13T07:42");
    expect(screen.getByRole("heading", { name: "From Winterthur: 50" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "To Winterthur: 0" })).toBeVisible();
    expect(screen.getByText("Within Winterthur: 50")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /^Zürich/ }));
    expect(onSelect.mock.lastCall?.[0].id).toBe("municipality:261");
  });

  it("counts people in an unnamed commune for the canton, without naming one", async () => {
    await show("canton:1");
    // 40 at home in Zürich, 50 at work there, 50 at school in Winterthur, 60 somewhere in the canton.
    expect(fact("Present now")).toHaveTextContent(/^200/);
    expect(fact("At work here")).toHaveTextContent("110");
  });

  it("offers fictional residents", async () => {
    const { onSelectPerson } = await show("municipality:261");
    await userEvent.click(screen.getByRole("button", { name: /^Synth-000000/ }));
    expect(onSelectPerson).toHaveBeenCalledWith(0);
  });
});

describe("PersonDetails", () => {
  const show = async (number: number) => {
    population.open();
    await ready();
    const person = population.person(number);
    const records = population.loaded?.records;
    if (!person || !records) throw new Error("no such person");
    const onSelectPerson = vi.fn<(person: number) => void>();
    render(
      <PersonDetails
        population={population}
        person={person}
        records={records}
        manifest={manifest}
        atlas={atlas}
        colors={palettes.light}
        onSelect={() => undefined}
        onSelectPerson={onSelectPerson}
        onShow={() => undefined}
      />,
    );
    return onSelectPerson;
  };

  it("says that the person does not exist, and what the plan is now", async () => {
    await show(1);
    expect(screen.getByText(/This person does not exist/)).toBeVisible();
    expect(screen.getByTestId("person-now")).toHaveTextContent("08:10: At work in Zürich");
    go("2027-01-13T07:40");
    expect(screen.getByTestId("person-now")).toHaveTextContent(
      "07:40: On the way from Winterthur to Zürich",
    );
    go("2027-01-16T07:40");
    expect(screen.getByTestId("person-now")).toHaveTextContent("no plan for this day");
    expect(screen.getByText(/build testbuild, seed 7/)).toBeVisible();
  });

  it("moves the shared clock from the plan, and leads to the household", async () => {
    const onSelectPerson = await show(1);
    await userEvent.click(screen.getByRole("button", { name: /^17:30/ }));
    expect(playback.view().calendar?.format(playback.view().instant)).toBe("2027-01-13T17:30");
    await userEvent.click(screen.getByRole("button", { name: /^Synth-000002/ }));
    expect(onSelectPerson).toHaveBeenCalledWith(2);
  });

  it("does not invent a name for a commune the source hides", async () => {
    await show(3);
    expect(screen.getByTestId("person-now")).toHaveTextContent(
      "At work in an unnamed commune in canton Zürich",
    );
  });
});

describe("ModelDialog", () => {
  it("separates fitted figures from compared ones and lists chosen numbers", async () => {
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
    population.open();
    await ready();
    render(
      <ModelDialog population={population} catalog={catalog} open onClose={() => undefined} />,
    );
    const fitted = screen.getByRole("table", { name: "Fitted to these figures" });
    expect(within(fitted).getAllByRole("row")).toHaveLength(2);
    const compared = screen.getByRole("table", { name: /not fitted/ });
    // No published figure is a dash, never a zero.
    expect(within(compared).getAllByRole("cell", { name: "–" })).toHaveLength(2);
    expect(within(compared).getByRole("cell", { name: "7.2%" })).toBeVisible();
    expect(screen.getByText(/The 10 people outside/)).toBeVisible();
    expect(screen.getByText("1 chosen numbers")).toBeInTheDocument();
  });
});
