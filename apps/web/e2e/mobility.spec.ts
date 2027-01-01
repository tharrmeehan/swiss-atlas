import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import {
  clock,
  inspector,
  openAtlas,
  openPlayback,
  search,
  selectVehicle,
  service,
  zoomInUrl,
} from "./helpers";

// A Wednesday morning in school term, on the line between Olten and Bern.
const MORNING = "t=2027-01-13T07:42";
const LANGENTHAL = `#map=10.50/47.2300/7.7000&${MORNING}`;
const LANGENTHAL_BUS = [0, 48] as const;

test("opens with the country in motion, labelled as scheduled", async ({ page }) => {
  await openPlayback(page);
  await expect(page.getByText("Scheduled playback · estimated positions")).toBeVisible();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  const before = await clock(page).textContent();
  await expect(clock(page)).not.toHaveText(before ?? "");
  await expect(page.getByRole("checkbox", { name: "Trains" })).toHaveAccessibleDescription(
    /\d+ running/,
  );
});

test("play, pause, speed, step, seek and reset control one clock", async ({ page }) => {
  await openPlayback(page, `#${MORNING}`);
  await expect(clock(page)).toHaveText("07:42:00");
  await page.getByRole("button", { name: "Forward 1 minute" }).click();
  await page.getByRole("button", { name: "Forward 1 minute" }).click();
  await page.getByRole("button", { name: "Back 1 minute" }).click();
  await expect(clock(page)).toHaveText("07:43:00");

  const slider = page.getByRole("slider", { name: "Time of day" });
  await slider.fill(String(18 * 3_600_000));
  await expect(clock(page)).toHaveText("18:00:00");
  await slider.press("ArrowLeft");
  await expect(clock(page)).toHaveText("17:59:00");

  await page.getByRole("combobox", { name: "Speed" }).selectOption("300");
  await page.getByRole("button", { name: "Play" }).click();
  await expect(clock(page)).toHaveText(/^18:0[3-9]/);
  await page.getByRole("button", { name: "Pause" }).click();
  const frozen = await clock(page).textContent();
  await page.waitForTimeout(400);
  await expect(clock(page)).toHaveText(frozen ?? "");

  await page.getByRole("button", { name: "Reset" }).click();
  await expect(clock(page)).toHaveText("07:42:00");
  await expect(page.getByRole("combobox", { name: "Speed" })).toHaveValue("60");
});

test("the same moment looks the same after going elsewhere and back", async ({ page }) => {
  await openPlayback(page, `#${MORNING}`);
  const counts = () =>
    page.getByRole("group", { name: "Services" }).locator(".layer-status").allTextContents();
  const before = await counts();
  const slider = page.getByRole("slider", { name: "Time of day" });
  await slider.fill(String(3 * 3_600_000));
  await expect.poll(counts).not.toEqual(before);
  await page.getByLabel("Date").fill("2027-07-18");
  await slider.fill(String(23 * 3_600_000));
  await page.getByLabel("Date").fill("2027-01-13");
  await slider.fill(String((7 * 60 + 42) * 60_000));
  await expect.poll(counts).toEqual(before);
});

test("playing past midnight goes on with the next day", async ({ page }) => {
  await openPlayback(page, "#t=2027-01-13T23:59");
  await page.getByRole("button", { name: "Play" }).click();
  await expect(clock(page)).toHaveText(/^00:0/);
  await expect(page.getByLabel("Date")).toHaveValue("2027-01-14");
  await expect(page.getByRole("checkbox", { name: "Trains" })).toHaveAccessibleDescription(
    /[1-9]\d* running/,
  );
});

test("a date outside the timetable is refused with a reason", async ({ page }) => {
  await openPlayback(page, `#${MORNING}`);
  await page.getByLabel("Date").fill("2028-02-01");
  await page.getByLabel("Date").press("Enter");
  await expect(page.getByRole("alert")).toContainText(
    "The timetable covers 13 December 2026 to 11 December 2027",
  );
  await expect(page.getByLabel("Date")).toHaveValue("2027-01-13");
  await page.getByLabel("Date").fill("2027-01-20");
  await expect(page.getByRole("alert")).toBeHidden();
  await expect(clock(page)).toHaveText("07:42:00");
});

test("a moving vehicle opens its journey, can be followed and restored from the link", async ({
  page,
}) => {
  await openPlayback(page, LANGENTHAL);
  await selectVehicle(page, ...LANGENTHAL_BUS);
  await expect(service(page).getByText("Next stop")).toBeVisible();
  await expect(service(page).locator("dd", { hasText: "Estimated" })).toContainText("not measured");
  const title = await service(page).getByRole("heading").textContent();
  const next = await service(page).locator("dd").first().textContent();

  // The link is written a moment after the last change.
  await expect(page).toHaveURL(/sel=trip:\d+\/\w+\/\d+\/31&t=2027-01-13T07:42/);
  await page.reload();
  await expect(service(page).getByRole("heading")).toHaveText(title ?? "");
  await expect(service(page).locator("dd").first()).toHaveText(next ?? "");

  await service(page).getByRole("button", { name: "Follow" }).click();
  const following = service(page).getByRole("button", { name: "Follow", pressed: true });
  await expect(following).toBeVisible();
  const zoom = zoomInUrl(page);
  await page.getByRole("button", { name: "Play" }).click();
  await page.getByRole("button", { name: "Zoom out" }).click();
  await expect.poll(() => zoomInUrl(page)).toBeCloseTo(zoom - 1, 1);
  await expect(following).toBeVisible();
  await page.getByRole("button", { name: "Pause" }).click();
  await page.mouse.move(700, 400);
  await page.mouse.down();
  await page.mouse.move(600, 300, { steps: 4 });
  await page.mouse.up();
  await expect(following).toBeHidden();

  // A finished journey stays open and says so.
  await page.getByRole("slider", { name: "Time of day" }).fill(String(23 * 3_600_000));
  await expect(service(page).getByText(/^Completed\./)).toBeVisible();
  await expect(service(page).getByRole("heading")).toHaveText(title ?? "");
});

test("a link to a trip of another timetable edition selects nothing", async ({ page }) => {
  await openPlayback(page, `#sel=trip:20200101/rail/15658/31&${MORNING}`);
  await expect(service(page)).toBeHidden();
  await expect(page).not.toHaveURL(/sel=/);
});

test("a station lists departures at the simulated time and leads to a journey", async ({
  page,
}) => {
  await openPlayback(page, `#${MORNING}`);
  await search(page, "Olten");
  await search(page, "Bern Wankdorf");
  const board = inspector(page).locator(".board");
  await expect(board.getByRole("heading", { name: "Scheduled departures" })).toBeVisible();
  const first = board.getByRole("listitem").first();
  await expect(first.locator("time")).toHaveText(/^07:4\d$/);
  await page.getByRole("slider", { name: "Time of day" }).fill(String(12 * 3_600_000));
  await expect(first.locator("time")).toHaveText(/^12:0\d$/);
  await board.getByRole("button", { name: "Arrivals" }).click();
  await expect(board.getByRole("heading", { name: "Scheduled arrivals" })).toBeVisible();
  await first.getByRole("button").click();
  await expect(service(page).getByRole("heading")).toBeFocused();
  const stops = service(page).locator(".stop-list");
  if ((await stops.getAttribute("open")) === null) await stops.locator("summary").click();
  await stops.getByRole("button", { name: "Bern Wankdorf" }).click();
  await expect(inspector(page).getByRole("heading", { name: "Bern Wankdorf" })).toBeVisible();
});

test("switching a mode off changes the map, not the counts", async ({ page }) => {
  await openPlayback(page, `#map=12.50/46.9480/7.4400&${MORNING}`);
  const map = page.getByTestId("map");
  const full = await map.screenshot();
  const buses = page.getByRole("checkbox", { name: "Buses" });
  const running = await page
    .locator(".layer-row", { has: buses })
    .locator(".layer-status")
    .textContent();
  await buses.uncheck();
  await expect(buses).toHaveAccessibleDescription(running ?? "");
  await expect.poll(async () => (await map.screenshot()).equals(full)).toBe(false);
  await expect(page).toHaveURL(/layers=(?!.*buses)/);
});

test("one missing timetable file leaves the others running", async ({ page }) => {
  await page.route("**/transit-rail.bin", (route) => route.fulfill({ status: 503 }));
  await openPlayback(page, `#sel=station:8503000&${MORNING}`);
  await expect(page.getByRole("checkbox", { name: "Trains" })).toHaveAccessibleDescription(
    "Could not be loaded",
  );
  await expect(inspector(page).getByText(/Timetable not available: trains/)).toBeVisible();
  await page.unroute("**/transit-rail.bin");
  await inspector(page).getByRole("button", { name: "Load again" }).click();
  await expect(page.getByRole("checkbox", { name: "Trains" })).toHaveAccessibleDescription(
    /running/,
  );
  await expect(inspector(page).locator(".board time").first()).toBeVisible();
});

test("a link to a journey explains itself while its timetable is missing", async ({ page }) => {
  await page.route("**/transit-rail.bin", (route) => route.fulfill({ status: 503 }));
  await openPlayback(page, `#sel=trip:20261219/rail/1/31&${MORNING}`);
  await expect(service(page).getByText("Timetable not available: trains")).toBeVisible();
  await expect(page).toHaveURL(/sel=trip:20261219\/rail\/1\/31&t=2027-01-13T07:42/);
});

test("a date can be typed key by key", async ({ page }) => {
  await openPlayback(page, "#t=2026-12-28T07:42");
  const field = page.getByLabel("Date");
  await field.focus();
  // The order of day, month and year follows the language of the browser: here month first.
  await page.keyboard.type("01132027");
  await expect(field).toHaveValue("2027-01-13");
  await expect(page.getByRole("alert")).toBeHidden();
  await expect(clock(page)).toHaveText("07:42:00");
});

test("without any timetable the atlas still works and offers a retry", async ({ page }) => {
  await page.route("**/transit.json", (route) => route.abort());
  await openAtlas(page);
  await expect(page.getByRole("alert")).toContainText("timetable could not be loaded");
  await search(page, "Lugano");
  await expect(inspector(page).getByRole("heading", { name: "Lugano" })).toBeVisible();
  await page.unroute("**/transit.json");
  await page.getByRole("button", { name: "Load timetable again" }).click();
  await expect(clock(page)).toBeVisible();
});

test("waits for the visitor when less motion is preferred", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openPlayback(page);
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible();
  await expect(clock(page)).toHaveText("07:30:00");
});

test("coverage states what is drawn and what is not", async ({ page }) => {
  await openPlayback(page, `#${MORNING}`);
  await page.getByRole("button", { name: "Data and sources" }).click();
  const coverage = page.getByRole("region", { name: "Timetable coverage" });
  await expect(coverage).toContainText("13 January 2027");
  for (const row of await coverage.getByRole("row").all()) {
    const cells = await row.getByRole("cell").allTextContents();
    if (cells.length === 0) continue;
    const [scheduled = 0, ...groups] = cells.map((text) => Number(text.replaceAll(/\D/g, "")));
    expect(groups.reduce((sum, count) => sum + count, 0)).toBe(scheduled);
  }
});

for (const theme of ["light", "dark"] as const) {
  test(`playback and journey have no detectable accessibility violations (${theme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    await openPlayback(page, LANGENTHAL);
    await selectVehicle(page, ...LANGENTHAL_BUS);
    const journey = await new AxeBuilder({ page }).exclude(".map").analyze();
    expect(journey.violations).toEqual([]);
    await service(page).getByRole("button", { name: "Close details" }).click();
    await search(page, "Bern Wankdorf");
    await expect(inspector(page).locator(".board time").first()).toBeVisible();
    const board = await new AxeBuilder({ page }).exclude(".map").analyze();
    expect(board.violations).toEqual([]);
  });
}
