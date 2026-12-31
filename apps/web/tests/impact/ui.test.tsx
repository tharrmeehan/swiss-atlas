/** The whole analysis on the page, with the published data and the worker without its thread. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { act, configure, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useImpact, type ImpactController } from "../../src/app/useImpact";
import type { ScenariosController } from "../../src/app/useScenarios";
import { transitManifestSchema } from "../../src/domain/contracts";
import {
  ReachHost,
  type ReachAnswer,
  type ReachRequest,
} from "../../src/features/impact/engine/host";
import type { ReachService } from "../../src/features/impact/engine/remote";
import { ImpactInspector } from "../../src/features/impact/ui/ImpactInspector";
import { ImpactPanel } from "../../src/features/impact/ui/ImpactPanel";
import { palettes } from "../../src/features/map/palette";
import { parseTimetable } from "../../src/features/mobility/data/timetable";
import { Encoding } from "../../src/features/mobility/encoding";
import { ServiceCalendar } from "../../src/features/mobility/engine/time";
import type { Playback } from "../../src/features/mobility/playback";
import { parseRecords } from "../../src/features/population/data/records";
import {
  buildPilotBaseline,
  PILOT_CORRIDORS,
  PILOT_DEFAULT_DATE,
  type PilotBaseline,
} from "../../src/features/scenarios/engine/pilot";
import { runScenario, type ScenarioResult } from "../../src/features/scenarios/engine/replan";
import type { Intervention } from "../../src/features/scenarios/engine/schema";
import type { CompareMode } from "../../src/features/scenarios/rendering/comparison";
import { atlas } from "../published";

// The searches run on this thread, over the whole country.
configure({ asyncUtilTimeout: 15_000 });
vi.setConfig({ testTimeout: 40_000 });

const file = (name: string) => readFileSync(join(import.meta.dirname, "../../public/data", name));
const unzip = (bytes: Uint8Array) => new Uint8Array(gunzipSync(bytes)).buffer;
const manifest = transitManifestSchema.parse(JSON.parse(file("transit.json").toString()));
const calendar = new ServiceCalendar(manifest.timezone, manifest.firstDate, manifest.lastDate);
const railBytes = unzip(file("transit-rail.bin"));
const rail = parseTimetable(railBytes, calendar.dayCount);
const records = parseRecords(unzip(file("population.bin")));
const build = (row: number) => {
  const corridor = PILOT_CORRIDORS[row];
  if (!corridor) throw new Error("no such corridor");
  return buildPilotBaseline(rail, calendar, records, manifest.feedVersion, PILOT_DEFAULT_DATE, {
    ...corridor,
    firstDate: manifest.firstDate,
    lastDate: manifest.lastDate,
  });
};
const baseline = build(0);
const runOn = (corridor: PilotBaseline, ...interventions: Intervention[]): ScenarioResult => {
  const result = runScenario(corridor, {
    schemaVersion: 1,
    baselineId: corridor.baselineId,
    serviceDate: PILOT_DEFAULT_DATE,
    timeZone: "Europe/Zurich",
    noticePolicy: "advance",
    seed: 1,
    interventions,
  });
  if (!result.ok) throw new Error(result.issues[0]?.message);
  return result;
};
const run = (...interventions: Intervention[]) => runOn(baseline, ...interventions);
const cancel = (row: number) => {
  const service = baseline.services[row];
  if (!service) throw new Error("no such service");
  return run({ id: "a", kind: "cancel_trip", tripInstanceId: service.tripInstanceId });
};
const view = { manifest, calendar, modes: { rail: "ready" } };
const playback = {
  subscribe: () => () => undefined,
  view: () => view,
  timetable: () => rail,
} as unknown as Playback;
const encoding = new Encoding("line", null, "light");

/** Answers wait until the test lets them through, in any order. */
type Held = { request: ReachRequest; answer: (value?: ReachAnswer | null) => void };
let held: Held[] | null;
let opened: () => Promise<void>;
let started: number;
let closed: number;
let requested: string[];
let factors: () => Response;

function service(): ReachService {
  started++;
  const host = new ReachHost(() => Promise.resolve(railBytes));
  return {
    open: async (request) => {
      await opened();
      await host.open(request);
    },
    path: (request) => host.path(request),
    reach: (request) => {
      const waiting = held;
      if (!waiting) return host.reach(request);
      return new Promise((resolve) => {
        waiting.push({
          request,
          answer: (value) => {
            if (value !== undefined) resolve(value);
            else void host.reach(request).then(resolve);
          },
        });
      });
    },
    close: () => {
      closed++;
    },
  };
}

let current: ImpactController;
type Scenario = {
  result: ScenarioResult | null;
  stale?: boolean;
  compareMode?: CompareMode;
  corridor?: PilotBaseline;
};

function Harness({ scenario, onRun }: { scenario: Scenario; onRun: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [select] = [() => undefined];
  const impact = useImpact({
    open: true,
    scenarios: {
      baseline: scenario.corridor ?? baseline,
      result: scenario.result,
      stale: scenario.stale ?? false,
      compareMode: scenario.compareMode ?? "difference",
      selectOutcome: select,
    } as unknown as ScenariosController,
    playback,
    atlas,
    encoding,
    start: service,
  });
  // Read by the tests, like the map reads it in the app.
  current = impact; // eslint-disable-line react-hooks/globals
  return impact.active ? (
    <>
      <ImpactPanel
        impact={impact}
        colors={palettes.light}
        compareMode="difference"
        onCompareMode={select}
        onSelectOrigin={impact.selectOrigin}
        onShowRegion={select}
        onRun={onRun}
        onRestore={select}
        onClose={impact.close}
      />
      {impact.status === "ready" && impact.originId !== null && (
        <ImpactInspector
          impact={impact}
          encoding={encoding}
          headingRef={heading}
          personName={(person) => `Person ${person}`}
          onClose={() => {
            impact.selectOrigin(null);
          }}
          onShowWay={select}
          onShowRider={undefined}
        />
      )}
    </>
  ) : (
    <button type="button" onClick={impact.open}>
      Open
    </button>
  );
}

beforeEach(() => {
  held = null;
  opened = () => Promise.resolve();
  [started, closed, requested] = [0, 0, []];
  factors = () => new Response(file("emissions.json").toString());
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", (url: string) => {
    requested.push(url);
    return Promise.resolve(factors());
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const headline = () => screen.findByTestId("impact-headline");
const press = async (name: string | RegExp) => {
  await userEvent.click(screen.getByRole("button", { name }));
};
async function show(scenario: Scenario) {
  const onRun = vi.fn();
  const page = render(<Harness scenario={scenario} onRun={onRun} />);
  await press("Open");
  return {
    onRun,
    change: (next: Scenario) => {
      page.rerender(<Harness scenario={next} onRun={onRun} />);
    },
  };
}

const first = cancel(0);
const guided = run({
  id: "a",
  kind: "cancel_trip",
  tripInstanceId: baseline.suggestedService?.tripInstanceId ?? "",
});

describe("loading", () => {
  it("asks for nothing before the analysis is opened", async () => {
    render(<Harness scenario={{ result: guided }} onRun={vi.fn()} />);
    expect([started, requested.length]).toEqual([0, 0]);
    await press("Open");
    await headline();
    expect(started).toBe(1);
    expect(requested).toEqual([expect.stringContaining("emissions.json")]);
  });

  it("keeps the other views when the factors are missing, and tries again", async () => {
    factors = () => new Response("", { status: 404 });
    await show({ result: guided });
    expect(await headline()).toHaveTextContent(/station areas/);
    await press("CO₂e");
    expect(await screen.findByRole("alert")).toHaveTextContent(/emission factors.*HTTP 404/);
    factors = () => new Response(file("emissions.json").toString());
    await press("Try again");
    expect(await headline()).toHaveTextContent(/kg CO₂e/);
  });

  it("rejects factors of another boundary instead of mixing them", async () => {
    const document = JSON.parse(file("emissions.json").toString()) as {
      factors: { boundary: string }[];
    };
    for (const factor of document.factors) factor.boundary = "life-cycle";
    factors = () => Response.json(document);
    await show({ result: guided });
    await press("CO₂e");
    expect(await screen.findByRole("alert")).toHaveTextContent(/data contract at factors\.0/);
  });

  it("starts a new worker after the timetable could not be read", async () => {
    opened = () => Promise.reject(new Error("transit-rail.bin returned HTTP 500"));
    await show({ result: guided });
    expect(await screen.findByRole("alert")).toHaveTextContent(/HTTP 500/);
    // Trips do not need the search.
    await press("Travelers");
    expect(await headline()).toHaveTextContent(/synthetic people affected/);
    await press("Reach");
    opened = () => Promise.resolve();
    await press("Try again");
    expect(await headline()).toHaveTextContent(/station areas/);
    expect([started, closed]).toEqual([2, 1]);
  });
});

describe("a changed question", () => {
  it("never shows the answer to an older one", async () => {
    held = [];
    const { change } = await show({ result: guided });
    await waitFor(() => {
      expect(held).toHaveLength(1);
    });
    change({ result: first });
    await waitFor(() => {
      expect(held).toHaveLength(2);
    });
    const [old, latest] = held;
    // The older one is answered last.
    latest?.answer();
    const text = (await headline()).textContent;
    old?.answer();
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect((await headline()).textContent).toBe(text);
    expect(current.experiment?.scenarioId).toBe(first.canonicalKey);
  });

  it("clears numbers when the draft changed, was reset or closes a road only", async () => {
    const { change, onRun } = await show({ result: guided });
    await headline();
    await userEvent.click(await screen.findByRole("button", { name: "Baden" }));
    await press("45 min");

    change({ result: guided, stale: true });
    expect(screen.getByTestId("impact-notice")).toHaveTextContent(/edited after the last run/);
    expect(screen.queryByTestId("impact-headline")).toBeNull();
    expect(current.points).toBeNull();
    await press("Run scenario");
    expect(onRun).toHaveBeenCalledOnce();

    change({ result: null });
    expect(screen.getByTestId("impact-notice")).toHaveTextContent(/No scenario is active/);
    const road = { ...guided.scenario, interventions: [{ kind: "close_road" }] };
    change({ result: { ...guided, scenario: road } as unknown as ScenarioResult });
    expect(screen.getByTestId("impact-notice")).toHaveTextContent(/covers trains only/);

    // What the visitor chose survives.
    change({ result: guided });
    await headline();
    expect(current).toMatchObject({ budget: 45, originId: "station:8503504" });
  });

  it("lets go of an origin that the other corridor does not have", async () => {
    const { change } = await show({ result: guided });
    await headline();
    await userEvent.click(screen.getByRole("button", { name: "Baden" }));
    const other = build(1);
    const tripInstanceId = other.suggestedService?.tripInstanceId ?? "";
    const result = runOn(other, { id: "a", kind: "cancel_trip", tripInstanceId });
    change({ result, corridor: other });
    await headline();
    expect(current.originId).toBeNull();
    act(() => {
      current.pick("station:8507000");
    });
    expect(current).toMatchObject({ originId: "station:8507000", destinationId: null });
  });

  it("says who stays at home and that no train changes", async () => {
    await show({ result: run({ id: "w", kind: "reduce_commute_demand", fraction: 1 }) });
    expect(await headline()).toHaveTextContent(/^This scenario changes no train/);
    expect(screen.getByText(/suggested by Scenario Lab leaves/)).toBeVisible();
    await press("Travelers");
    expect(await headline()).toHaveTextContent(/The scenario takes out \d+ more trips\.$/);
    const completed = baseline.assignments.filter(({ itinerary }) => itinerary !== null).length;
    const before = current.trips.filter(({ beforeArrival }) => beforeArrival !== undefined).length;
    expect(before).toBe(completed);
  });

  it("closes a trip that a filter hides", async () => {
    await show({ result: guided });
    await press("Travelers");
    await headline();
    await userEvent.click(screen.getByRole("button", { name: "Wettingen" }));
    await press("Show evidence");
    await userEvent.click(screen.getAllByRole("button", { name: /^Person \d+ to/ })[0] as Element);
    expect(current.demandId).not.toBeNull();
    await userEvent.selectOptions(screen.getByLabelText("Planned departure"), "late");
    expect(current).toMatchObject({ demandId: null, evidence: true });
    await press("← Back");
    expect(screen.getByRole("button", { name: "Show evidence" })).toBeVisible();
  });

  it("recalculates reach only for a new departure, and nothing for a new budget", async () => {
    await show({ result: guided });
    await headline();
    const { trips, ledger, experiment } = current;
    await press("60 min");
    expect([current.trips, current.ledger, current.experiment?.id]).toEqual([
      trips,
      ledger,
      experiment?.id,
    ]);
    expect(current.trips).toBe(trips);
    act(() => {
      current.setDeparture("10:00");
    });
    await waitFor(() => {
      expect(current.reach.state).toBe("ready");
    });
    expect(current.departure).toEqual({ time: "10:00", chosen: true });
    expect(current.trips).toBe(trips);
    // At ten, the train of the morning is long gone. That is a result, not an error.
    expect(await headline()).toHaveTextContent(/^No origin reaches more or fewer/);
    expect(current.experiment?.id).not.toBe(experiment?.id);
  });
});

describe("evidence", () => {
  it("leads from an origin to a lost station and back, step by step", async () => {
    await show({ result: guided });
    await headline();
    await userEvent.click(screen.getByRole("button", { name: "Baden" }));
    const details = screen.getByRole("region", { name: "Regional impact details" });
    expect(within(details).getByRole("heading", { name: "Baden" })).toHaveFocus();
    await userEvent.click(within(details).getByRole("button", { name: "Show evidence" }));
    const lost = within(details).getByRole("heading", { name: /^No longer in reach/ });
    const [station] = within(lost.parentElement ?? details).getAllByRole("button");
    if (station) await userEvent.click(station);
    expect(await within(details).findByText("Missed train")).toBeVisible();
    expect(await within(details).findByText("Way after")).toBeVisible();
    expect(current.comparison?.features.length).toBeGreaterThan(0);
    await userEvent.click(within(details).getByRole("button", { name: "← Back" }));
    expect(within(details).getByRole("heading", { name: /^No longer in reach/ })).toBeVisible();
    await userEvent.click(within(details).getByRole("button", { name: "← Back" }));
    expect(within(details).getByRole("button", { name: "Show evidence" })).toBeVisible();
    expect(current.originId).toBe("station:8503504");
  });

  it("understands clicks on the map, but leaves other stations alone", async () => {
    await show({ result: guided });
    await headline();
    const click = (id: string) => {
      let meant = false;
      act(() => {
        meant = current.pick(id);
      });
      return meant;
    };
    expect(click("station:8501120")).toBe(false);
    expect(click("station:8503504")).toBe(true);
    expect(click("station:8503508")).toBe(true);
    expect(current).toMatchObject({
      originId: "station:8503504",
      destinationId: "station:8503508",
    });
  });
});

describe("the table", () => {
  it("sorts by every column with the keyboard and says how", async () => {
    await show({ result: guided });
    await headline();
    const names = () =>
      screen.getAllByRole("rowheader").map((cell) => within(cell).getByRole("button").textContent);
    const header = screen.getByRole("columnheader", { name: "From" });
    within(header).getByRole("button").focus();
    await userEvent.keyboard("{Enter}");
    expect(header).toHaveAttribute("aria-sort", "ascending");
    expect(names()).toEqual([...names()].sort((a, b) => a.localeCompare(b, "de-CH")));
    await userEvent.keyboard("{Enter}");
    expect(header).toHaveAttribute("aria-sort", "descending");
    expect(names().at(-1)).toBe("Aarau");
  });

  it("agrees with the export", async () => {
    await show({ result: guided });
    await headline();
    const row = screen.getByRole("button", { name: "Baden" }).closest("tr");
    const shown = within(row as HTMLElement)
      .getAllByRole("cell")
      .map((cell) => Number(cell.textContent.replace("−", "-")));
    const lines = current.exportCsv()?.text.split("\n") ?? [];
    const columns = lines[0]?.split(",") ?? [];
    const line = lines.find((text) => /,reachable,.*,Baden,/.test(text))?.split(",") ?? [];
    expect(
      ["before", "after", "change"].map((name) => Number(line[columns.indexOf(name)])),
    ).toEqual(shown);
    expect(JSON.parse(current.exportManifest()?.text ?? "{}")).toMatchObject({
      experiment: { id: current.experiment?.id, serviceDate: PILOT_DEFAULT_DATE },
      scenario: { interventions: [{ kind: "cancel_trip" }] },
    });
  });
});

describe("the fictional example", () => {
  it("runs through the same page, marked as invented and off the map", async () => {
    await show({ result: null });
    await press(/worked example/);
    expect(await headline()).toHaveTextContent(
      "From Origin B, 3 destinations within 30 minutes of 07:30 become 3 (1 lost, 1 gained).",
    );
    expect(screen.getByText(/invented numbers/)).toBeVisible();
    expect(current.points?.features).toEqual([]);
    expect(screen.getByText("4 of 5 comparable")).toBeVisible();

    await press("Travelers");
    expect(await headline()).toHaveTextContent(
      /^1 trip of 4 completed trips can no longer be made/,
    );
    await userEvent.click(screen.getByRole("button", { name: "Origin A" }));
    await press("Show evidence");
    await press(/^Person P2/);
    expect(screen.getByText(/no delay to put into the median/)).toBeVisible();

    await press("CO₂e");
    expect(await headline()).toHaveTextContent("+0.500 kg (more), for 2 of 3 completed pairs");
    await press("Show evidence");
    await press(/^Person P1/);
    expect(screen.getByText(/10\.0 km × 180\.00 g per vehicle.*= 900 g/)).toBeVisible();
  });
});
