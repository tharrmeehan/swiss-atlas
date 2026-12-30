import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { clock, openAtlas } from "./helpers";

const MORNING = "t=2027-01-13T07:30";

test("cancels a real pilot departure, compares baseline/scenario/difference and resets cleanly", async ({
  page,
}) => {
  await openAtlas(page, `#${MORNING}`);
  await page.getByRole("button", { name: "Scenarios", exact: true }).click();

  const preview = page.getByTestId("scenario-target-preview");
  await expect(preview).toBeVisible();
  await expect(preview).toContainText("assigned synthetic riders");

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
  const select = page.getByLabel("Scheduled departure");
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

test("delays a departure, closes a directed road and round-trips JSON export/import", async ({
  page,
}) => {
  await openAtlas(page, `#${MORNING}`);
  await page.getByRole("button", { name: "Scenarios", exact: true }).click();
  await expect(page.getByTestId("scenario-target-preview")).toBeVisible();

  // 1. Delay departure (+15 min preset)
  await page.getByRole("button", { name: "Delay train", exact: true }).click();
  await page.getByRole("button", { name: "+15 min", exact: true }).click();
  await page.getByRole("button", { name: "Run scenario" }).click();
  await expect(page.getByTestId("scenario-summary")).toBeVisible();
  await expect(page.getByText("Missed baseline transfers")).toBeVisible();

  // Export JSON bundle, reset, then re-import and verify identical canonical digest.
  const digestText = await page.locator(".scenario-panel code").first().textContent();
  expect(digestText).toMatch(/^scn-[0-9a-f]{16}$/);

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export JSON", exact: true }).click();
  const download = await downloadPromise;
  const exportedPath = await download.path();
  expect(exportedPath).toBeTruthy();
  const exportedJson = exportedPath ? readFileSync(exportedPath, "utf8") : "";

  await page.getByRole("button", { name: "Reset", exact: true }).first().click();
  await expect(page.getByTestId("scenario-summary")).toBeHidden();

  await page.getByLabel("Import scenario JSON file").setInputFiles({
    name: "roundtrip.json",
    mimeType: "application/json",
    buffer: Buffer.from(exportedJson),
  });
  await expect(page.getByTestId("scenario-summary")).toBeVisible();
  await expect(page.locator(".scenario-panel code").first()).toHaveText(digestText ?? "");

  // Reject stale baseline JSON cleanly with inline error.
  await page.getByLabel("Import scenario JSON file").setInputFiles({
    name: "stale.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        baselineId: "stale-baseline-v0",
        serviceDate: "2027-01-13",
        timeZone: "Europe/Zurich",
        noticePolicy: "advance",
        seed: 1,
        interventions: [],
      }),
    ),
  });
  await expect(page.getByRole("alert")).toContainText("Baseline mismatch");

  // 2. Close a directed road segment [08:00, 08:30)
  await page.getByRole("button", { name: "Close road", exact: true }).click();
  await expect(page.getByTestId("scenario-road-preview")).toContainText("Private-car");
  await page.getByRole("button", { name: "Run scenario" }).click();
  const roadSummary = page.getByTestId("scenario-road-summary");
  await expect(roadSummary).toBeVisible();
  await expect(roadSummary).toContainText("Cars entering in window");
  await expect(page.getByTestId("scenario-road-trips")).toContainText("+7 min");
  await expect(page.getByTestId("scenario-road-trips")).toContainText("Unaffected");

  // Reset cleanly clears road scenario too.
  await page.getByRole("button", { name: "Reset", exact: true }).first().click();
  await expect(roadSummary).toBeHidden();
});

test("supports P1 combined edits, undo/redo, WFH demand suppression and second pilot corridor", async ({
  page,
}) => {
  await openAtlas(page, `#${MORNING}`);
  await page.getByRole("button", { name: "Scenarios", exact: true }).click();
  await expect(page.getByTestId("scenario-target-preview")).toBeVisible();

  // Combine Cancel train + Work from home (25%), test Undo/Redo, then run.
  await page.getByRole("button", { name: "+ Combine edit", exact: true }).click();
  await expect(page.getByTestId("scenario-queue")).toContainText("Combined edits (1)");
  await page.getByRole("button", { name: "Work from home", exact: true }).click();
  await page.getByRole("button", { name: "+ Combine edit", exact: true }).click();
  await expect(page.getByTestId("scenario-queue")).toContainText("Combined edits (2)");

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByTestId("scenario-queue")).toContainText("Combined edits (1)");
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await expect(page.getByTestId("scenario-queue")).toContainText("Combined edits (2)");

  await page.getByRole("button", { name: "Run scenario" }).click();
  await expect(page.getByTestId("scenario-summary")).toContainText("Suppressed (WFH)");

  // Switch to the second real pilot corridor (Bern – Thun – Olten) and run a cancellation.
  await page.getByLabel("Pilot corridor").selectOption("bern-thun-olten-rail-v1");
  await expect(page.getByTestId("scenario-target-preview")).toBeVisible();
  await page.getByRole("button", { name: "Run scenario" }).click();
  await expect(page.getByTestId("scenario-summary")).toContainText("Directly exposed");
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
