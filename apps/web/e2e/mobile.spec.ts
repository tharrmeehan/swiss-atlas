import { expect, test } from "@playwright/test";
import { inspector, openAtlas, search } from "./helpers";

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
