import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { EAST_HOUSES, HAMLET, service as federal, WEST_HOUSES } from "../tests/buildings/fixture";
import { clock, openAtlas, openPlayback, selectVehicle, service, zoomInUrl } from "./helpers";

/**
 * The federal services are replaced by a hamlet with known houses. Nothing here needs the network,
 * and nothing here proves that the real models arrive: see the release notes for that.
 */
type Federal = {
  asked: string[];
  /** Status to answer with, by part of the address. */
  broken: Map<string, number | "offline" | "nonsense">;
  /** Milliseconds to wait, by part of the address. */
  slow: Map<string, number>;
};

async function serveHamlet(page: Page): Promise<Federal> {
  const state: Federal = { asked: [], broken: new Map(), slow: new Map() };
  await page.route("https://3d.geo.admin.ch/**", async (route) => {
    const url = route.request().url();
    state.asked.push(url);
    const find = <T>(map: Map<string, T>) => [...map].find(([part]) => url.includes(part))?.[1];
    const delay = find(state.slow);
    if (delay !== undefined) await new Promise((resolve) => setTimeout(resolve, delay));
    const broken = find(state.broken);
    const headers = { "access-control-allow-origin": "*" };
    const answer = async () => {
      if (broken === "offline") return route.abort("internetdisconnected");
      if (broken === "nonsense") return route.fulfill({ headers, body: "<html>Sorry</html>" });
      if (broken !== undefined) return route.fulfill({ headers, status: broken });
      const body = federal(url);
      return body
        ? route.fulfill({ headers, body: Buffer.from(body) })
        : route.fulfill({ headers, status: 404 });
    };
    // The page may have lost interest meanwhile.
    await answer().catch(() => undefined);
  });
  return state;
}

const { longitude, latitude } = HAMLET;
const map = (zoom: number, bearing = 0, pitch = 0) =>
  `#map=${zoom}/${latitude}/${longitude}/${bearing}/${pitch}`;
/** Only ground, so that no street or vehicle takes the pixels the tests look at. */
const BARE = "&layers=buildings";
const WITHOUT = "&layers=";

const buildings = (page: Page) => page.getByRole("checkbox", { name: "3D buildings" });
const notice = (page: Page) => page.getByTestId("building-notice");
const state = (page: Page, value: string) =>
  expect(page.locator(".app")).toHaveAttribute("data-buildings", value);

/** Colours of the screen, each as one number for its brightness. */
async function brightness(page: Page, points: readonly [x: number, y: number][]) {
  const picture = (await page.screenshot()).toString("base64");
  return page.evaluate(
    async ([picture, points]) => {
      const image = await createImageBitmap(
        await (await fetch(`data:image/png;base64,${picture}`)).blob(),
      );
      const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
      if (!context) throw new Error("no canvas");
      context.drawImage(image, 0, 0);
      return points.map(([x, y]) => {
        const [r = 0, g = 0, b = 0] = context.getImageData(Math.round(x), Math.round(y), 1, 1).data;
        return r + g + b;
      });
    },
    [picture, points] as const,
  );
}

/** Where a place lies on the screen, seen from above. Metres east and north of the hamlet. */
function onScreen(east: number, north: number, zoom: number, bearing = 0): [number, number] {
  const pixels = (512 * 2 ** zoom) / (40_075_017 * Math.cos((latitude * Math.PI) / 180));
  const turn = (bearing * Math.PI) / 180;
  const [x, y] = [
    east * Math.cos(turn) - north * Math.sin(turn),
    -(east * Math.sin(turn) + north * Math.cos(turn)),
  ];
  return [720 + x * pixels, 450 + y * pixels];
}

/** A point on the southern half of each roof, and one on the ground between two houses. */
const roofs = (zoom: number, bearing = 0) =>
  [...WEST_HOUSES, ...EAST_HOUSES]
    .filter(({ east }) => Math.abs(east) < 120)
    .map(({ east, north }) => onScreen(east, north - 3, zoom, bearing));
const ground = (zoom: number, bearing = 0) =>
  [-110, -70, 50, 90].map((east) => onScreen(east, 20, zoom, bearing));

test("asks nobody and loads nothing until buildings are wanted and near", async ({ page }) => {
  const hamlet = await serveHamlet(page);
  const code: string[] = [];
  page.on("request", (request) => {
    if (/runtime|draco/.test(request.url())) code.push(request.url());
  });
  await openAtlas(page, map(16.5));
  await expect(buildings(page)).not.toBeChecked();
  await page.getByRole("button", { name: "Show all of Switzerland" }).click();
  await expect.poll(() => zoomInUrl(page)).toBeLessThan(8);
  await buildings(page).check();
  await expect(notice(page)).toHaveText("Zoom in to see buildings");
  await expect(buildings(page)).toHaveAccessibleDescription("Zoom in to see buildings");
  await page.waitForTimeout(500);
  expect([hamlet.asked, code]).toEqual([[], []]);
});

for (const bearing of [0, 180, 35]) {
  test(`draws every house where it stands, turned by ${bearing} degrees`, async ({ page }) => {
    await serveHamlet(page);
    const turned = bearing > 180 ? bearing - 360 : bearing;
    const points = [...roofs(17, bearing), ...ground(17, bearing)];
    await openAtlas(page, map(17, turned) + WITHOUT);
    const before = await brightness(page, points);
    await buildings(page).check();
    await state(page, "visible");
    await expect(notice(page)).toBeEmpty();
    const count = roofs(17).length;
    await expect
      .poll(async () => {
        const after = await brightness(page, points);
        return after.map((value, at) => Math.abs(value - (before[at] ?? value)) > 15);
      })
      .toEqual(points.map((_, at) => at < count));

    await buildings(page).uncheck();
    await state(page, "off");
    await expect.poll(() => brightness(page, points)).toEqual(before);
  });
}

test("switches with the keyboard, and tilts and returns without losing the place", async ({
  page,
}) => {
  await serveHamlet(page);
  await openAtlas(page, map(16, 20) + "&sel=municipality:4021");
  const before = page.url();
  await buildings(page).focus();
  await page.keyboard.press("Space");
  await state(page, "visible");
  await expect(page).toHaveURL(/layers=[^&]*buildings/);
  // The switch alone moves nothing.
  expect(page.url().split("&layers")[0]).toBe(before);

  await page.getByRole("button", { name: "Tilt map" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#map=16\.00\/47\.4745\/8\.3065\/20\/50&sel=municipality:4021/);
  const back = page.getByRole("button", { name: "Return to 2D" });
  await expect(back).toBeFocused();
  await page.keyboard.press("Enter");
  await state(page, "off");
  await expect(page.locator(".maplibregl-canvas")).toBeFocused();
  await expect(page).toHaveURL(before);
  await expect(buildings(page)).not.toBeChecked();
});

test("opens a shared view with its buildings, angle and detail", async ({ page }) => {
  await serveHamlet(page);
  await openAtlas(page, map(16, 30, 50) + "&layers=rail,buildings&quality=high");
  await state(page, "visible");
  await expect(page.getByRole("combobox", { name: "Detail of 3D buildings" })).toHaveValue("high");
  await page.getByRole("combobox", { name: "Detail of 3D buildings" }).selectOption("performance");
  await expect(page).toHaveURL(/quality=performance/);
  await state(page, "visible");
  await page.reload();
  await state(page, "visible");
  await expect(page).toHaveURL(/\/30\/50&layers=rail,buildings&quality=performance/);
});

test("keeps the other houses when a tile is missing, and brings it back", async ({ page }) => {
  const hamlet = await serveHamlet(page);
  hamlet.broken.set("east.b3dm", 404);
  await openAtlas(page, map(17) + BARE);
  await state(page, "partial");
  await expect(notice(page)).toHaveText("Some buildings could not load");
  // The map itself is fine.
  await expect(page.getByRole("alert")).toBeHidden();
  hamlet.broken.clear();
  await page.getByRole("button", { name: "Retry" }).click();
  await state(page, "visible");
  await expect(notice(page)).toBeEmpty();
  expect(hamlet.asked.filter((url) => url.includes("west.b3dm"))).toHaveLength(1);
});

for (const [name, part, answer, text] of [
  ["refuses", "tileset.json", 429, "Buildings could not be loaded"],
  ["is offline", "3d.geo.admin.ch", "offline", "Buildings could not be loaded"],
  ["answers nonsense", "v1/tileset.json", "nonsense", "Buildings could not be loaded"],
  ["sends broken models", ".b3dm", "nonsense", "Buildings could not be loaded"],
] as const) {
  test(`goes on playing when the service ${name}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const hamlet = await serveHamlet(page);
    hamlet.broken.set(part, answer);
    await openPlayback(page, `${map(16)}&t=2027-01-13T07:42`);
    await buildings(page).check();
    await expect(notice(page)).toHaveText(text);
    await state(page, "unavailable");
    await page.getByRole("button", { name: "Forward 1 minute" }).click();
    await expect(clock(page)).toHaveText("07:43:00");
    await expect(page.getByRole("alert")).toBeHidden();
    hamlet.broken.clear();
    await page.getByRole("button", { name: "Retry" }).click();
    await state(page, "visible");
    expect(errors).toEqual([]);
  });
}

test("does not call an empty place a failure", async ({ page }) => {
  await serveHamlet(page);
  await openAtlas(page, "#map=16/47.4900/8.3400" + BARE);
  await expect(notice(page)).toHaveText("No building models published here");
  await state(page, "empty");
});

test("changes nothing about a followed journey", async ({ page }) => {
  await serveHamlet(page);
  await openPlayback(page, `${map(15.5)}&t=2027-01-13T07:42`);
  await selectVehicle(page, 32, 32); // Bus 7 towards Wettingen, seen from above.
  // The link follows a moment later.
  await expect(page).toHaveURL(/sel=trip:/);
  const trip = /sel=trip:[^&]+/.exec(page.url())?.[0] ?? "no trip";
  /** What the journey is at a moment, and where the map is when it follows it there. */
  const journey = async () => {
    await page
      .getByRole("slider", { name: /time/i })
      .first()
      .fill(String(7 * 3_600_000 + 2_580_000));
    await service(page).getByRole("button", { name: "Follow" }).click();
    await page.waitForTimeout(1200);
    await page.keyboard.press("Escape");
    await expect(service(page).getByRole("button", { name: "Follow" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await page.waitForTimeout(300);
    return {
      clock: await clock(page).textContent(),
      details: await service(page).innerText(),
      link: page.url().replace(/&layers=[^&]*/, ""),
    };
  };
  const off = await journey();
  expect(off.link).toContain(trip);
  expect(off.clock).toBe("07:43:00");
  await buildings(page).check();
  await state(page, "visible");
  expect(await journey()).toEqual(off);
  await buildings(page).uncheck();
  expect(await journey()).toEqual(off);
});

test("follows a vehicle out of building coverage at the highest speed", async ({ page }) => {
  const wallTime = Date.UTC(2027, 0, 13, 7);
  await page.clock.install({ time: wallTime });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await serveHamlet(page);
  await openPlayback(page, `${map(15.5, 0, 50)}&t=2027-01-13T07:42`);
  await selectVehicle(page, 32, 16); // The same bus, now seen at a pitch.
  await buildings(page).check();
  await state(page, "visible");
  const speed = page.getByRole("combobox", { name: "Speed" });
  await speed.selectOption({ index: (await speed.locator("option").count()) - 1 });
  await service(page).getByRole("button", { name: "Follow" }).click();
  await state(page, "visible");
  await page.clock.pauseAt(wallTime + 60_000);
  await page.getByRole("button", { name: "Play" }).press("Enter");
  // Advance past the hamlet but stop before the bus arrives at 07:54.
  await page.clock.runFor(2_150);
  await page.getByRole("button", { name: "Pause" }).press("Enter");
  await page.clock.resume();
  await expect(clock(page)).toHaveText(/^07:52:/);
  await state(page, "empty");
  await expect(service(page).getByRole("button", { name: "Follow" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(service(page)).toBeVisible();
  expect(errors).toEqual([]);
});

test("can be switched fast and often, and leaves no worker behind", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const hamlet = await serveHamlet(page);
  hamlet.slow.set(".b3dm", 300);
  await openAtlas(page, map(17) + WITHOUT);
  const workers = page.workers().length;
  for (let round = 0; round < 5; round++) await buildings(page).click();
  await state(page, "visible");
  await expect.poll(() => page.workers().length).toBe(workers + 1);
  const points = roofs(17);
  const [lit = 0] = await brightness(page, points.slice(0, 1));
  await page.getByRole("button", { name: "Dark map" }).click();
  await expect
    .poll(async () => (await brightness(page, points.slice(0, 1)))[0])
    .toBeLessThan(lit - 200);
  await buildings(page).click();
  await state(page, "off");
  await expect.poll(() => page.workers().length).toBe(workers);
  const asked = hamlet.asked.length;
  await page.waitForTimeout(600);
  expect(hamlet.asked).toHaveLength(asked);
  expect(errors).toEqual([]);
});

test("returns after the map was loaded again and after the graphics card forgot", async ({
  page,
}) => {
  await serveHamlet(page);
  await page.route("**/mobility.pmtiles", (route) => route.fulfill({ status: 503 }));
  await openAtlas(page, map(17) + BARE);
  await state(page, "visible");
  const points = roofs(17);
  const roofsNow = async () => brightness(page, points);
  const before = await roofsNow();
  await page.unroute("**/mobility.pmtiles");
  await page.getByRole("button", { name: "Load map again" }).click();
  await expect(page.getByRole("alert")).toBeHidden();
  await expect.poll(roofsNow).toEqual(before);

  await page.evaluate(async () => {
    const canvas = document.querySelector<HTMLCanvasElement>(".maplibregl-canvas");
    const extension = canvas?.getContext("webgl2")?.getExtension("WEBGL_lose_context");
    if (!extension) throw new Error("the context cannot be lost");
    extension.loseContext();
    await new Promise((resolve) => setTimeout(resolve, 200));
    extension.restoreContext();
  });
  await expect.poll(roofsNow, { timeout: 30_000 }).toEqual(before);
  await state(page, "visible");
});

test("does not animate the tilt for visitors who prefer no motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await serveHamlet(page);
  await openAtlas(page, map(16) + BARE);
  await page.getByRole("button", { name: "Tilt map" }).click();
  await expect(page).toHaveURL(/\/0\/50&/, { timeout: 1000 });
});

test("steps back behind the colours of an analysis and returns", async ({ page }) => {
  await serveHamlet(page);
  await openAtlas(page, map(17) + BARE);
  await state(page, "visible");
  const points = roofs(17).slice(0, 1);
  const [before] = await brightness(page, points);
  await page.getByRole("button", { name: "Scenarios", exact: true }).click();
  await expect.poll(async () => (await brightness(page, points))[0]).not.toBe(before);
  await state(page, "visible");
  await page.getByRole("button", { name: "Map", exact: true }).click();
  await expect.poll(async () => (await brightness(page, points))[0]).toBe(before);
  await expect(buildings(page)).toBeChecked();
});

for (const theme of ["Dark map", "Light map"] as const) {
  test(`is accessible after choosing ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme === "Dark map" ? "light" : "dark" });
    const hamlet = await serveHamlet(page);
    hamlet.broken.set("east.b3dm", 404);
    await openAtlas(page, map(16) + BARE);
    await page.getByRole("button", { name: theme }).click();
    await state(page, "partial");
    expect((await new AxeBuilder({ page }).exclude(".map").analyze()).violations).toEqual([]);
  });
}
