import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { clock, openAtlas } from "./helpers";

const MORNING = "t=2027-01-13T07:30";

test("cancels a real pilot departure, compares baseline/scenario/difference and resets cleanly", async ({
  page,
}) => {
  await openAtlas(page, `#${MORNING}`);
  await page.getByRole("button", { name: "Scenarios", exact: true }).click();

  // Baseline preview shows real scheduled departure with assigned synthetic riders.
  const preview = page.getByTestId("scenario-target-preview");
  await expect(preview).toBeVisible();
  await expect(preview).toContainText("assigned synthetic riders");

  // Run scenario: summary and first affected commuter appear immediately.
  await page.getByRole("button", { name: "Run scenario" }).click();
  const summary = page.getByTestId("scenario-summary");
  await expect(summary).toBeVisible();
  await expect(summary).toContainText("Directly exposed");

  const riderPanel = page.getByRole("region", { name: "Scenario rider comparison" });
  await expect(riderPanel).toBeVisible();
  await expect(riderPanel).toContainText("Baseline itinerary (former)");
  await expect(riderPanel).toContainText("Scenario itinerary (replacement)");

  // Toggling Baseline / Scenario / Difference preserves the exact synchronized clock.
  const timeBefore = await clock(page).textContent();
  await page.getByRole("button", { name: "Baseline", exact: true }).click();
  await expect(page.getByRole("button", { name: "Baseline", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(clock(page)).toHaveText(timeBefore ?? "");

  await page.getByRole("button", { name: "Scenario", exact: true }).click();
  await expect(page.getByRole("button", { name: "Scenario", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(clock(page)).toHaveText(timeBefore ?? "");

  await page.getByRole("button", { name: "Difference", exact: true }).click();
  await expect(clock(page)).toHaveText(timeBefore ?? "");

  // Editing the target marks the previous run stale without mutating the baseline.
  const select = page.getByLabel("Scheduled departure to cancel");
  const options = await select.locator("option").all();
  expect(options.length).toBeGreaterThan(2);
  const secondValue = await options[1]?.getAttribute("value");
  expect(secondValue).toBeTruthy();
  if (secondValue) await select.selectOption(secondValue);
  await expect(page.getByText(/Draft edited since last run/)).toBeVisible();

  // Reset restores baseline cleanly and keeps the clock intact.
  await page.getByRole("button", { name: "Reset", exact: true }).first().click();
  await expect(summary).toBeHidden();
  await expect(riderPanel).toBeHidden();
  await expect(clock(page)).toHaveText(timeBefore ?? "");
});

for (const scheme of ["light", "dark"] as const) {
  test(`Scenario Lab panel and rider comparison are accessible (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openAtlas(page, `#${MORNING}`);
    await page.getByRole("button", { name: "Scenarios", exact: true }).click();
    await expect(page.getByTestId("scenario-target-preview")).toBeVisible();
    await page.getByRole("button", { name: "Run scenario" }).click();
    await expect(page.getByTestId("scenario-rider-details")).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).exclude(".map").analyze();
    expect(violations).toEqual([]);
  });
}
