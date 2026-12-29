import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { clock, inspector, openAtlas, openPlayback, zoomInUrl } from "./helpers";

// A Wednesday during school term.
const MORNING = "t=2027-01-13T07:42";
const BADEN = "map=14.50/47.4735/8.3065";

const resident = (page: Page) => page.getByRole("region", { name: "Fictional resident" });
const walk = (page: Page) => resident(page).getByRole("region", { name: "On foot" });
const now = (page: Page) => page.getByTestId("walk-now");
const random = (page: Page) => page.getByRole("button", { name: "Random walker" }).first();
const seek = (page: Page, minute: number) =>
  page.getByRole("slider", { name: "Time of day" }).fill(String(minute * 60_000));
const minuteOf = (text: string) => {
  const [hour = 0, minute = 0] = text.split(":").map(Number);
  return hour * 60 + minute;
};

async function openWalkers(page: Page, hash = `#${BADEN}&${MORNING}&population=present`) {
  await openAtlas(page, hash);
  await expect(page.getByTestId("walkers-now")).toContainText("on a walk now in");
}

test("streets and paths appear in towns and can be switched off", async ({ page }) => {
  await openPlayback(page, `#${BADEN}&t=2027-01-13T03:30`);
  const map = page.getByTestId("map");
  const full = await map.screenshot();
  await page.getByRole("checkbox", { name: "Footpaths and tracks" }).uncheck();
  await expect.poll(async () => (await map.screenshot()).equals(full)).toBe(false);
  const streets = await map.screenshot();
  await page.getByRole("checkbox", { name: "Roads and streets" }).uncheck();
  await expect.poll(async () => (await map.screenshot()).equals(streets)).toBe(false);
  await expect(page).toHaveURL(/layers=(?!.*(roads|paths))/);
});

test("the country does not load any street", async ({ page }) => {
  const files: string[] = [];
  page.on("request", (request) => files.push(new URL(request.url()).pathname));
  await openPlayback(page, `#${MORNING}`);
  const parts = files.filter((path) => path.endsWith("streets.pmtiles"));
  // The header and directory of the archive, but no tile.
  expect(parts.length).toBeLessThanOrEqual(2);
  expect(files.filter((path) => path.includes("walks"))).toEqual([]);
});

test("a click on a street tells what is mapped and what is not published", async ({ page }) => {
  // Weite Gasse in the old town of Baden, without anything else around the pointer.
  await openAtlas(page, "#map=17.00/47.4727/8.3062&layers=roads");
  const box = { x: 720, y: 450 };
  for (let step = 0; step < 24; step++) {
    await page.mouse.click(box.x + step * 8, box.y);
    if (await inspector(page).getByText("Width class").isVisible()) break;
  }
  await expect(inspector(page).getByText("Width class")).toBeVisible();
  await expect(inspector(page)).toContainText("Shown because it is mapped");
  await expect(inspector(page).getByRole("link", { name: "swissTLM3D" })).toBeVisible();
});

test("a random walker can be followed along the way, forwards and backwards", async ({ page }) => {
  await openWalkers(page);
  await random(page).click();
  await expect(resident(page).getByRole("heading", { name: /^Synth-\d{6}$/ })).toBeFocused();
  await expect(now(page)).toHaveText(/^Walking, .* of /);
  await expect(walk(page)).toContainText("Synthetic, estimated");
  await expect(page).toHaveURL(/sel=person:\w+\/\d+/);

  const planned = await walk(page)
    .getByText(/^\d\d:\d\d to \d\d:\d\d/)
    .textContent();
  const [departure = "", arrival = ""] = planned?.match(/\d\d:\d\d/g) ?? [];
  await seek(page, minuteOf(departure));
  await expect(now(page)).toHaveText(/^Walking, 0 m of /);
  await seek(page, minuteOf(departure) + 4);
  await expect(now(page)).not.toHaveText(/^Walking, 0 m/);
  const later = await now(page).textContent();

  const follow = walk(page).getByRole("button", { name: "Follow" });
  await follow.click();
  await expect(follow).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("combobox", { name: "Speed" }).selectOption("30");
  await page.getByRole("button", { name: "Play" }).click();
  await expect(now(page)).not.toHaveText(later ?? "");
  await expect(follow).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Pause" }).click();
  await follow.click();
  const followed = page.url();
  // The camera went along.
  await expect(page).not.toHaveURL(new RegExp(BADEN.replaceAll(".", "\\.")));

  // The same moment shows the same state, whichever way it is reached.
  await seek(page, minuteOf(departure) + 4);
  await expect(now(page)).toHaveText(later ?? "");
  // The arrival is no longer part of the walk.
  await seek(page, minuteOf(arrival));
  await expect(now(page)).toHaveAttribute("data-state", "at_activity");
  await seek(page, minuteOf(arrival) - 1);
  await expect(now(page)).toHaveAttribute("data-state", "walking");
  expect(followed).toContain("sel=person");

  // Another one is somebody else, and dragging the map ends following.
  const first = await resident(page).getByRole("heading").first().textContent();
  await follow.click();
  await page.mouse.move(700, 300);
  await page.mouse.down();
  await page.mouse.move(600, 340, { steps: 4 });
  await page.mouse.up();
  await expect(follow).toHaveAttribute("aria-pressed", "false");
  await seek(page, minuteOf("16:30"));
  await random(page).click();
  await expect(resident(page).getByRole("heading").first()).not.toHaveText(first ?? "");
});

test("a dot on the map opens its resident", async ({ page }) => {
  await openWalkers(page);
  await random(page).click();
  await expect(now(page)).toHaveText(/^Walking/);
  const name = await resident(page).getByRole("heading").first().textContent();
  await walk(page).getByRole("button", { name: "Follow" }).click();
  await page.waitForTimeout(500);
  await resident(page).getByRole("button", { name: "Close details" }).click();
  await expect(resident(page)).toBeHidden();
  // A followed resident stays in the middle of what the panels leave free.
  const height = await page.evaluate(() =>
    Number.parseInt(
      getComputedStyle(document.documentElement).getPropertyValue("--playback-height"),
    ),
  );
  const [x, y] = [(336 + 1440 - 368) / 2, (32 + 900 - height - 56) / 2];
  await page.mouse.click(x, y);
  await expect(resident(page).getByRole("heading").first()).toHaveText(name ?? "");
});

test("walks neither change the population nor the timetable", async ({ page }) => {
  await openPlayback(page, `#${BADEN}&${MORNING}`);
  const services = () =>
    page.getByRole("group", { name: "Services" }).locator(".layer-status").allTextContents();
  const before = await services();
  await page.getByRole("button", { name: "Population", exact: true }).click();
  const composition = page.getByRole("figure", { name: "What the fictional residents do now" });
  await expect(page.getByTestId("walkers-now")).toContainText("on a walk now in Baden");
  const people = await composition.textContent();
  await page.getByRole("checkbox", { name: "Fictional walkers" }).uncheck();
  await expect(page).toHaveURL(/nowalkers/);
  expect(await composition.textContent()).toBe(people);
  await page.getByRole("checkbox", { name: "Scheduled vehicles" }).check();
  await expect(clock(page)).toHaveText("07:42:00");
  await page.getByRole("button", { name: "Map", exact: true }).click();
  expect(await services()).toEqual(before);
});

test("a place in the list leads to its walkers, a weekend to nobody", async ({ page }) => {
  await openAtlas(page, `#${MORNING}&population=present`);
  await page.getByRole("button", { name: /^Zermatt/ }).click();
  await expect(page.getByTestId("walkers-now")).toContainText("on a walk now in Zermatt");
  await expect.poll(() => zoomInUrl(page)).toBeGreaterThan(13);
  // The village, not the middle of a commune full of glaciers.
  await expect(page).toHaveURL(/map=14\.00\/46\.0[12]/);
  await page.getByLabel("Date").fill("2027-01-16");
  await expect(page.getByTestId("walkers-now")).toHaveText("Nobody walks on days without a model.");
  await expect(random(page)).toBeDisabled();
});

test("a resident of another commune has no way, and says where there are some", async ({
  page,
}) => {
  await openAtlas(page, `#${MORNING}&population=present&sel=municipality:351`);
  await inspector(page)
    .getByRole("button", { name: /^Synth-/ })
    .first()
    .click();
  await expect(walk(page)).toContainText(
    "No walking routes here. They exist for residents of Baden, Winterthur, Zürich and Zermatt.",
  );
  await walk(page).getByRole("button", { name: "Random walker" }).click();
  await expect(now(page)).toHaveText(/^Walking/);
});

test("a late answer does not override what was done meanwhile", async ({ page }) => {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/walks-4021.bin", async (route) => {
    await held;
    await route.continue();
  });
  await openAtlas(page, `#${MORNING}&population=present,all,nowalkers`);
  await page.getByRole("button", { name: "Random walker" }).click();
  await page.getByRole("button", { name: "Map", exact: true }).click();
  const loaded = page.waitForResponse("**/walks-4021.bin");
  release();
  await loaded;
  await page.waitForTimeout(500);
  await expect(resident(page)).toBeHidden();
  await expect(page).not.toHaveURL(/sel=person/);
});

test("showing the whole day's places ends following", async ({ page }) => {
  await openWalkers(page);
  await random(page).click();
  const follow = walk(page).getByRole("button", { name: "Follow" });
  await follow.click();
  const close = zoomInUrl(page);
  await resident(page).getByRole("button", { name: "Show on map" }).click();
  await expect(follow).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => zoomInUrl(page)).toBeLessThan(close);
});

test("a link restores the walker and the moment", async ({ page }) => {
  await openWalkers(page);
  await random(page).click();
  const text = await now(page).textContent();
  await expect(page).toHaveURL(/sel=person/);
  const name = await resident(page).getByRole("heading").first().textContent();
  await page.waitForTimeout(1500);
  await page.reload();
  await expect(resident(page).getByRole("heading").first()).toHaveText(name ?? "");
  await expect(now(page)).toHaveText(text ?? "");
});

test("a missing walk file is explained and can be loaded again", async ({ page }) => {
  await page.route("**/walks-4021.bin", (route) => route.fulfill({ status: 503 }));
  await openAtlas(page, `#${BADEN}&${MORNING}&population=present`);
  await expect(page.getByRole("alert")).toContainText("Walks could not be loaded");
  await expect(page.getByTestId("model-day")).toHaveText("Modelled weekday, 07:42");
  await page.unroute("**/walks-4021.bin");
  await page.getByRole("button", { name: "Load again" }).click();
  await expect(page.getByTestId("walkers-now")).toContainText("on a walk now in Baden");
});

test("missing streets are named and leave the rest of the map", async ({ page }) => {
  await page.route("**/streets.pmtiles", (route) => route.fulfill({ status: 404 }));
  await openAtlas(page, `#${BADEN}`);
  await expect(page.getByRole("alert")).toContainText("Streets and paths could not be loaded");
  await page.unroute("**/streets.pmtiles");
  await page.getByRole("button", { name: "Load map again" }).click();
  await expect(page.getByRole("alert")).toBeHidden();
});

test("the model explains where walks are known and why most trips have none", async ({ page }) => {
  await openWalkers(page);
  await page.getByRole("button", { name: "How the population is made" }).click();
  const dialog = page.getByRole("dialog", { name: "How the population is made" });
  await expect(dialog.getByRole("row", { name: /^Baden/ })).toContainText("104");
  await expect(dialog).toContainText("The share with one is not a share of walking");
  await expect(dialog).toContainText("Weidmann");
});

for (const theme of ["light", "dark"] as const) {
  test(`walks have no detectable accessibility violations (${theme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await openWalkers(page);
    await random(page).click();
    await expect(now(page)).toBeVisible();
    await walk(page).getByText("street pieces").click();
    const result = await new AxeBuilder({ page }).exclude(".map").analyze();
    expect(result.violations).toEqual([]);
  });
}
