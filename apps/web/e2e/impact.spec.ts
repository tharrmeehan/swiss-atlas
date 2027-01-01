import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { clock, inspector, openAtlas, search, zoomInUrl } from "./helpers";

const MORNING = "#map=10.20/47.4300/8.3000&t=2027-01-13T06:53";

const headline = (page: Page) => page.getByTestId("impact-headline");
const details = (page: Page) => page.getByRole("region", { name: "Regional impact details" });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const origin = (page: Page, name: string) =>
  page.locator(".impact-table").getByRole("button", { name, exact: true });

async function openImpact(page: Page, hash = MORNING): Promise<void> {
  await openAtlas(page, hash);
  await button(page, "Scenarios").click();
  await button(page, "Run scenario").click();
  await page.getByRole("button", { name: /^Regional impact/ }).click();
  await expect(headline(page)).toBeVisible();
}

/** The numbers of a row as the table shows them. */
async function row(page: Page, name: string): Promise<string[]> {
  const cells = page.locator(".impact-table tr", { has: button(page, name) }).getByRole("cell");
  await expect(cells).toHaveCount(3);
  return cells.allTextContents();
}

test("walks through reach, travelers and emissions of one canceled train", async ({ page }) => {
  // This walkthrough waits for several analyses of the committed national inputs.
  test.slow();
  const loaded: string[] = [];
  page.on("request", (request) => {
    if (/emissions\.json|example-|transit-rail/.test(request.url())) loaded.push(request.url());
  });
  await openAtlas(page, MORNING);
  await button(page, "Scenarios").click();
  await button(page, "Run scenario").click();
  await expect(page.getByTestId("scenario-summary")).toBeVisible();
  // Only the timetable that playback needs anyway.
  expect(loaded.map((url) => url.split("/").at(-1))).toEqual(["transit-rail.bin"]);

  await page.getByRole("button", { name: /^Regional impact/ }).click();
  await expect(headline(page)).toContainText(/station areas within 30 minutes of 06:53/);
  await expect(page.getByTestId("impact-scenario")).toContainText(
    /13 January 2027\. .+ from .+ to .+\(.+\): canceled\./,
  );
  const [zoom, time] = [zoomInUrl(page), await clock(page).textContent()];

  // From the origin with the largest change to one lost station and the train that is missing.
  const first = page.locator(".impact-table tbody button").first();
  const name = (await first.textContent()) ?? "";
  const shown = await row(page, name);
  await first.click();
  await expect(details(page).getByRole("heading", { name })).toBeFocused();
  await details(page).getByRole("button", { name: "Show evidence" }).click();
  await details(page).locator(".related button").first().click();
  await expect(details(page)).toContainText("Lost: no longer within 30 minutes");
  await expect(details(page)).toContainText(/Missed train.*canceled in this scenario/);
  await expect(details(page).getByText("Way before")).toBeVisible();
  await details(page).getByRole("button", { name: "← Back" }).click();
  await expect(details(page).getByRole("heading", { name: /^No longer in reach/ })).toBeVisible();

  // Travelers: one trip, its paired itineraries and the way back.
  await button(page, "Travelers").click();
  await expect(headline(page)).toContainText(/affected\.$/);
  const people = await headline(page).textContent();
  await page.locator(".impact-table tbody button").first().click();
  await details(page).getByRole("button", { name: "Show evidence" }).click();
  await details(page).locator(".related button").first().click();
  await details(page).getByRole("button", { name: "Compare itineraries" }).click();
  const rider = page.getByRole("region", { name: "Scenario rider comparison" });
  await expect(rider).toContainText("Baseline itinerary (former)");
  await expect(rider.getByRole("heading", { level: 2 })).toBeFocused();
  await rider.getByRole("button", { name: "← Back to regional impact" }).click();
  await expect(details(page)).toContainText("Arrival before");

  // Emissions: distance times factor, leg by leg.
  await button(page, "CO₂e").click();
  await expect(headline(page)).toContainText(/kg CO₂e before, .+ completed pairs/);
  const footprint = await headline(page).textContent();
  await details(page).getByRole("button", { name: "Show evidence" }).click();
  await details(page).locator(".related button").first().click();
  await expect(details(page)).toContainText(/km × \d\.\d\d g = [\d.]+ g/);

  // Another budget changes reach and nothing else.
  await button(page, "Reach").click();
  await button(page, "45 min").click();
  await expect(headline(page)).toContainText("within 45 minutes");
  expect(await row(page, name)).not.toEqual(shown);
  await button(page, "Travelers").click();
  await expect(headline(page)).toHaveText(people ?? "");
  await button(page, "CO₂e").click();
  await expect(headline(page)).toHaveText(footprint ?? "");

  // One step back to the plan. Camera and time stay, and so does the choice of the visitor.
  await button(page, "Restore baseline").click();
  await expect(page.getByTestId("impact-notice")).toContainText("No scenario is active");
  await expect(details(page)).toBeHidden();
  await expect(clock(page)).toHaveText(time ?? "");
  expect(zoomInUrl(page)).toBe(zoom);
  await button(page, "Run scenario").click();
  await expect(headline(page)).toHaveText(footprint ?? "");
});

test("exports what it shows, without people", async ({ page }) => {
  await openImpact(page);
  const shown = await row(page, "Baden");
  const save = async (name: string) => {
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      button(page, name).click(),
    ]);
    return readFileSync(await download.path(), "utf8");
  };
  const csv = await save("Export CSV");
  const columns = csv.split("\n")[0]?.split(",") ?? [];
  const line =
    csv
      .split("\n")
      .find((text) => /,reachable,.*,Baden,/.test(text))
      ?.split(",") ?? [];
  const [before, after, change] = ["before", "after", "change"].map(
    (name) => line[columns.indexOf(name)],
  );
  expect([before, after, change]).toEqual(shown.map((text) => text.replace("−", "-")));
  await button(page, "Travelers").click();
  expect(await save("Export CSV")).not.toMatch(/Synth|cb9317ac:\d/);
  const manifest = JSON.parse(await save("Export manifest")) as Record<string, unknown>;
  expect(manifest).toMatchObject({
    manifestVersion: "1.0",
    experiment: { kind: "pilot", serviceDate: "2027-01-13", departure: "2027-01-13T06:53" },
    emissions: { factors: [{ mode: "rail" }] },
  });
});

test("keeps up with quick changes and clears numbers of an edited draft", async ({ page }) => {
  // The scenario runs twice against the committed national inputs.
  test.slow();
  await openImpact(page);
  const departure = page.getByLabel("Depart at");
  for (const time of ["07:10", "08:20", "09:30", "12:15"]) await departure.fill(time);
  await expect(headline(page)).toContainText("minutes of 12:15");
  await button(page, "Back to the train").click();
  await expect(headline(page)).toContainText("minutes of 06:53");

  await page.getByRole("button", { name: "← Back to Scenario Lab" }).click();
  await expect(page.getByRole("button", { name: /^Regional impact/ })).toBeFocused();
  // A place that is selected meanwhile covers the analysis, and closing it brings it back.
  await page.getByRole("button", { name: /^Regional impact/ }).click();
  await origin(page, "Baden").click();
  await search(page, "Aarau");
  await expect(inspector(page).getByRole("heading", { name: "Aarau" })).toBeVisible();
  await expect(details(page)).toBeHidden();
  await inspector(page).getByRole("button", { name: "Close details" }).click();
  await expect(details(page).getByRole("heading", { name: "Baden" })).toBeVisible();
  await page.getByRole("button", { name: "← Back to Scenario Lab" }).click();

  await button(page, "Delay train").click();
  await page.getByRole("button", { name: /^Regional impact/ }).click();
  await expect(page.getByTestId("impact-notice")).toContainText("edited after the last run");
  await expect(headline(page)).toBeHidden();
  await button(page, "Run scenario").click();
  await expect(page.getByTestId("impact-scenario")).toContainText("10 minutes late");
  await expect(headline(page)).toBeVisible();
});

test("opens the fictional example without a scenario run", async ({ page }) => {
  await openImpact(page);
  await button(page, "Open the worked example (invented)").click();
  await expect(headline(page)).toContainText("From Origin B, 3 destinations");
  await expect(page.getByText("Worked example with invented numbers.")).toBeVisible();
  await button(page, "CO₂e").click();
  await expect(headline(page)).toContainText("+0.500 kg (more), for 2 of 3 completed pairs");
  await button(page, "Back to the pilot").click();
  await expect(headline(page)).toContainText("completed pairs");
});

for (const scheme of ["light", "dark"] as const) {
  test(`all three views are accessible (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openImpact(page);
    await origin(page, "Baden").click();
    for (const view of ["Reach", "Travelers", "CO₂e"]) {
      await button(page, view).click();
      await expect(headline(page)).toBeVisible();
      const { violations } = await new AxeBuilder({ page }).exclude(".map").analyze();
      expect(violations.map(({ id, nodes }) => [id, nodes.map(({ html }) => html)])).toEqual([]);
    }
  });
}
