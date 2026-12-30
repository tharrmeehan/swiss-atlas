import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TransitManifest, TransitMode } from "../../src/domain/contracts";
import { Playback, type ShownSnapshot } from "../../src/features/mobility/playback";
import { encodeFeed, LINE, STOPS } from "./feed";

const info = (mode: TransitMode) => ({
  mode,
  path: `transit-${mode}.bin`,
  trips: 1,
  patterns: 1,
  legs: 2,
  stopPairs: 2,
  stopPairsWithPath: 2,
  headwayTripsExcluded: 0,
  pathDatasetIds: [],
  pathMethod: "",
  daily: { complete: [], partial: [], unmapped: [], onRequest: [] },
});
const manifest: TransitManifest = {
  schemaVersion: "1.0",
  datasetId: "test",
  feedVersion: "test",
  timezone: "Europe/Berlin",
  firstDate: "2027-01-04",
  lastDate: "2027-01-17",
  latestMinute: 1440,
  modes: [info("rail"), info("bus")],
};
const file = (mode: TransitMode) =>
  gzipSync(
    new Uint8Array(
      encodeFeed({
        mode,
        dayCount: 14,
        stops: STOPS,
        patterns: [LINE],
        trips: [
          {
            pattern: 0,
            start: 480,
            days: [0],
            times: [
              [0, 0],
              [30, 30],
              [60, 60],
            ],
          },
        ],
      }),
    ),
  );

let broken: Set<string>;
let playback: Playback;

beforeEach(() => {
  broken = new Set();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", (url: string) => {
    const name = url.split("/").at(-1) ?? "";
    if (broken.has(name)) return Promise.resolve(new Response(null, { status: 503 }));
    return Promise.resolve(
      name === "transit.json"
        ? Response.json(manifest)
        : new Response(file(name.includes("bus") ? "bus" : "rail")),
    );
  });
});

afterEach(() => {
  playback.stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function open(at?: string) {
  playback = new Playback({ at, autoplay: false, reducedMotion: false });
  playback.start();
}

const settled = (modes: Partial<Record<TransitMode, string>>) =>
  vi.waitFor(() => {
    expect(playback.view().modes).toMatchObject(modes);
  });

const time = () => {
  const { calendar, instant } = playback.view();
  const { date, hour, minute } = calendar!.local(instant);
  return `${date} ${hour}:${String(minute).padStart(2, "0")}`;
};

describe("playback", () => {
  it("opens at the linked time, or in the morning of a covered day", async () => {
    open("2027-01-04T08:15");
    await settled({ rail: "ready", bus: "ready", tram: "absent" });
    expect(time()).toBe("2027-01-04 8:15");
    playback.seek(0);
    expect(time()).toBe("2027-01-04 0:00");
    playback.reset();
    expect(time()).toBe("2027-01-04 8:15");
  });

  it("ignores a linked time outside the timetable", async () => {
    open("2031-01-04T08:15");
    await settled({ rail: "ready" });
    expect(time()).toMatch(/ 7:30$/);
  });

  it("keeps the other modes when one cannot be loaded, and loads it on request", async () => {
    broken.add("transit-rail.bin");
    open();
    await settled({ rail: "failed", bus: "ready" });
    broken.clear();
    playback.retry();
    await settled({ rail: "ready", bus: "ready" });
  });

  it("requests every file only once, however often somebody asks", async () => {
    broken.add("transit-rail.bin");
    open();
    await settled({ rail: "failed", bus: "ready" });
    broken.clear();
    const requested: string[] = [];
    const original = fetch;
    vi.stubGlobal("fetch", (url: string) => {
      requested.push(url.split("/").at(-1) ?? "");
      return original(url);
    });
    playback.retry();
    playback.retry();
    expect(playback.view().modes.rail).toBe("loading");
    playback.seek(0);
    await settled({ rail: "ready", bus: "ready" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(requested).toEqual(["transit-rail.bin"]);
  });

  it("reports a missing timetable and recovers", async () => {
    broken.add("transit.json");
    open();
    await vi.waitFor(() => {
      expect(playback.view().error).toBe(true);
    });
    expect(playback.view().calendar).toBeNull();
    broken.clear();
    playback.retry();
    await settled({ rail: "ready" });
    expect(playback.view().error).toBe(false);
  });

  it("counts hidden modes but draws only shown ones", async () => {
    const drawn: ShownSnapshot[][] = [];
    open("2027-01-04T08:15");
    playback.attach({
      draw: (snapshots) => drawn.push([...snapshots]),
      metresPerPixel: () => 100,
      follow: () => undefined,
    });
    playback.show(new Set(["bus"]));
    await settled({ rail: "ready", bus: "ready" });
    await vi.waitFor(() => {
      expect(playback.view().totals).toMatchObject({ rail: { moving: 1 }, bus: { moving: 1 } });
    });
    expect(drawn.at(-1)?.map(({ mode }) => mode)).toEqual(["bus"]);
    expect(playback.pick(0, 0, 1)?.mode).toBe("bus");
  });

  it("pauses while the page is hidden and goes on afterwards", async () => {
    open("2027-01-04T08:15");
    await settled({ rail: "ready" });
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    playback.play();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(playback.view().playing).toBe(false);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(playback.view().playing).toBe(true);
    playback.pause();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(playback.view().playing).toBe(false);
  });

  it("applies non-mutating scenario cancel and delay overrides identically across direct seek and step replay", async () => {
    let lastX = NaN;
    let lastY = NaN;
    let lastCount = -1;
    open("2027-01-04T08:15");
    playback.attach({
      draw: (snapshots) => {
        const rail = snapshots.find((s) => s.mode === "rail");
        lastCount = rail?.snapshot.count ?? 0;
        lastX = rail && rail.snapshot.count > 0 ? rail.snapshot.x[0]! : NaN;
        lastY = rail && rail.snapshot.count > 0 ? rail.snapshot.y[0]! : NaN;
      },
      metresPerPixel: () => 100,
      follow: () => undefined,
    });
    playback.show(new Set(["rail"]));
    await settled({ rail: "ready", bus: "ready" });
    await vi.waitFor(() => {
      expect(lastCount).toBe(1);
    });

    const baseJourney = playback.journey({ mode: "rail", trip: 0, day: 0 })!;
    const baseDeparture = baseJourney.origin.departure;
    const baseXAt0815 = lastX;
    const baseYAt0815 = lastY;

    // Delay trip 0 by +10 minutes (600 s): at 08:15 it is only 5 min into its journey instead of 15 min.
    playback.setDelays(
      new Map([
        ["rail:0:0", { mode: "rail", trip: 0, day: 0, fromStopSequence: 0, delaySeconds: 600 }],
      ]),
    );
    const delayedJourney = playback.journey({ mode: "rail", trip: 0, day: 0 })!;
    expect(delayedJourney.origin.departure).toBe(baseDeparture + 600_000);

    // Seek directly to 08:25 (10 min later): delayed train must be at exact same place as baseline at 08:15!
    const cal = playback.view().calendar!;
    const t0825 = cal.parse("2027-01-04T08:25")!;
    playback.seek(t0825);
    await vi.waitFor(() => {
      expect(lastX).toBeCloseTo(baseXAt0815, 6);
      expect(lastY).toBeCloseTo(baseYAt0815, 6);
    });

    // Step forward from 08:24 by 1 minute to 08:25 -> identical position as direct seek.
    playback.seek(cal.parse("2027-01-04T08:24")!);
    playback.step(60_000);
    await vi.waitFor(() => {
      expect(lastX).toBeCloseTo(baseXAt0815, 6);
      expect(lastY).toBeCloseTo(baseYAt0815, 6);
    });

    // Cancel hides the vehicle completely; clearing overrides restores untouched baseline timetable.
    playback.setCanceled(new Set(["rail:0:0"]));
    await vi.waitFor(() => {
      expect(lastCount).toBe(0);
    });
    playback.setCanceled(null);
    playback.setDelays(null);
    expect(playback.journey({ mode: "rail", trip: 0, day: 0 })!.origin.departure).toBe(
      baseDeparture,
    );
  });
});
