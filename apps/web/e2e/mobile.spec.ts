import { expect, test } from "@playwright/test";
import {
  clock,
  inspector,
  openAtlas,
  openPlayback,
  search,
  selectVehicle,
  service,
} from "./helpers";

test("works on a phone without covering the map or scrolling sideways", async ({ page }) => {
  await openAtlas(page);
  const handle = page.getByRole("button", { name: "Map layers" });
  const rail = page.getByRole("checkbox", { name: "Railways" });
  await expect(rail).toBeHidden();
  await handle.click();
  await rail.uncheck();
  await expect(page).toHaveURL(/layers=/);
  await handle.click();
  await expect(rail).toBeHidden();

  await search(page, "Lausanne");
  await expect(inspector(page).getByRole("heading", { name: "Lausanne" })).toBeVisible();
  await expect(handle).toBeHidden();
  const sheet = await inspector(page).boundingBox();
  expect(sheet?.height).toBeLessThan(844 / 2);
  await expect(page.getByText("© swisstopo")).toBeInViewport();

  await inspector(page).getByRole("button", { name: "Close details" }).click();
  await expect(handle).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});

test("plays the timetable and shows a journey on a phone", async ({ page }) => {
  await openPlayback(page, "#map=10.50/47.2300/7.7000&t=2027-01-13T07:42");
  await page.getByRole("button", { name: "Forward 1 minute" }).click();
  await expect(clock(page)).toHaveText("07:43:00");
  await expect(page.getByText("Scheduled playback · estimated positions")).toBeInViewport();

  await selectVehicle(page);
  await expect(service(page).getByRole("button", { name: "Follow" })).toBeInViewport();
  const sheet = await service(page).boundingBox();
  const bar = await page.getByRole("region", { name: "Timetable playback" }).boundingBox();
  expect((sheet?.y ?? 0) + (sheet?.height ?? 0)).toBeLessThanOrEqual((bar?.y ?? 0) + 1);
  for (const button of await page.locator(".playback button, .playback select").all()) {
    await expect(button).toBeInViewport({ ratio: 1 });
  }
});
