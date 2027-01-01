import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  clock,
  inspector,
  openAtlas,
  openPlayback,
  search,
  selectVehicle,
  service,
} from "./helpers";

const MORNING = "t=2027-01-13T07:42";
const ZURICH = `#map=14.00/47.3720/8.5400&${MORNING}`;
// From routes.txt of the ZVV: tram 4 is FFFFFF on 11296F.
const TRAM_4 = "#11296f";
const TRAMS = "#8c1d5a";

/** Pixels of the map that have exactly this colour. */
async function pixels(page: Page, color: string): Promise<number> {
  const image = await page.getByTestId("map").screenshot();
  return page.evaluate(
    async ([data, wanted]) => {
      const bitmap = await createImageBitmap(await (await fetch(data)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no canvas");
      context.drawImage(bitmap, 0, 0);
      const { buffer } = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
      const values = new DataView(buffer);
      const target = Number.parseInt(wanted.slice(1), 16);
      let count = 0;
      for (let at = 0; at < values.byteLength; at += 4) {
        if (values.getUint32(at) >>> 8 === target) count++;
      }
      return count;
    },
    [`data:image/png;base64,${image.toString("base64")}`, color] as const,
  );
}

const colorBy = (page: Page) => page.getByRole("combobox", { name: "Colour by" });

test("vehicles have the published colour of their line, in both themes", async ({ page }) => {
  await openPlayback(page, ZURICH);
  await expect(page.getByText(/^Official, \d+% of trips$/)).toBeVisible();
  await expect.poll(() => pixels(page, TRAM_4)).toBeGreaterThan(200);
  await page.getByRole("button", { name: "Dark map" }).click();
  await expect(page.getByRole("button", { name: "Light map" })).toBeVisible();
  await expect.poll(() => pixels(page, TRAM_4)).toBeGreaterThan(200);
});

test("changing the meaning of colours leaves time, place and layers alone", async ({ page }) => {
  await openPlayback(page, ZURICH);
  await expect.poll(() => pixels(page, TRAM_4)).toBeGreaterThan(200);
  const counts = () =>
    page.getByRole("group", { name: "Services" }).locator(".layer-row").allTextContents();
  const before = await counts();

  await colorBy(page).selectOption("mode");
  await expect.poll(() => pixels(page, TRAMS)).toBeGreaterThan(500);
  expect(await pixels(page, TRAM_4)).toBe(0);
  for (const [mode, entry] of [
    ["category", "Night buses"],
    ["operator", "All other operators"],
    ["state", "Standing at a stop"],
  ] as const) {
    await colorBy(page).selectOption(mode);
    await expect(page.getByText(entry, { exact: true })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`color=${mode}`));
  }
  await expect(clock(page)).toHaveText("07:42:00");
  await expect(page).toHaveURL(/map=14\.00\/47\.3720\/8\.5400/);
  expect(await counts()).toEqual(before);

  // The choice is part of the link, and goes back with the layers.
  await page.reload();
  await expect(colorBy(page)).toHaveValue("state");
  await page.getByRole("button", { name: "Restore default layers" }).click();
  await expect(colorBy(page)).toHaveValue("line");
  await expect(page).not.toHaveURL(/color=/);
});

test("the inspector gives the exact values with their source", async ({ page }) => {
  await openPlayback(page, `#map=13.50/47.3769/8.5417&${MORNING}&layers=trams,rail,tram`);
  await selectVehicle(page, 0, 0); // Tram 13 towards Frankental.
  const fact = service(page).locator("dt", { hasText: "Line colour" }).locator("+ dd");
  await expect(fact).toContainText(/#[0-9a-f]{6}/);
  await expect(fact).toContainText("Official");
  await expect(fact.getByRole("link")).toHaveAttribute("href", /data\.stadt-zuerich\.ch/);
  const published = (await fact.locator("code").first().textContent()) ?? "";
  // The same colour in the sign, and on the way on the map.
  const badge = service(page).locator(".line-badge");
  const rgb = [1, 3, 5].map((at) => Number.parseInt(published.slice(at, at + 2), 16));
  await expect(badge).toHaveCSS("background-color", `rgb(${rgb.join(", ")})`);
  await service(page).getByRole("button", { name: "Show route" }).click();
  await expect.poll(() => pixels(page, published)).toBeGreaterThan(400);
});

test("a station board shows lines in their colours and marks the others", async ({ page }) => {
  await openPlayback(page, `#${MORNING}`);
  await search(page, "Zürich HB");
  const board = inspector(page);
  await board.getByRole("button", { name: "Show more within 2 hours" }).click();
  const colored = board.locator(".line-badge", { hasText: /^IR36$/ }).first();
  await expect(colored).toHaveCSS("background-color", "rgb(175, 24, 112)");
  const plain = board.locator(".line-badge", { hasText: /^S14$/ }).first();
  await expect(plain).toHaveAttribute("data-missing", "true");
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations).toEqual([]);
});

test("the list of lines tells lines with one name apart", async ({ page }) => {
  await openPlayback(page, `#${MORNING}`);
  await page.getByRole("button", { name: "All lines and their colours" }).click();
  const dialog = page.getByRole("dialog", { name: "Data and sources" });
  await expect(dialog.getByRole("heading", { name: "Line colours", exact: true })).toBeFocused();
  await dialog.getByRole("searchbox", { name: "Line or operator" }).fill("S9 Schweizerische");
  await expect(dialog.getByRole("status")).toContainText("3 of");
  const rows = dialog.locator(".line-list > li");
  await expect(rows.filter({ hasText: "Lenzburg" })).toContainText("#a3cf45");
  await expect(rows.filter({ hasText: "Olten" })).toContainText("#64358c");
  await expect(rows.filter({ hasText: "Schaffhausen" })).toContainText("Not published");
  const { violations } = await new AxeBuilder({ page }).include("dialog").analyze();
  expect(violations).toEqual([]);
});

test("without the file of colours, vehicles run in the colours of their mode", async ({ page }) => {
  let broken = true;
  await page.route("**/data/colors.json", (route) =>
    broken ? route.fulfill({ status: 503 }) : route.continue(),
  );
  await openPlayback(page, ZURICH);
  await expect(page.getByRole("alert")).toContainText("Line colours could not be loaded");
  await expect.poll(() => pixels(page, TRAMS)).toBeGreaterThan(500);
  broken = false;
  await page.getByRole("button", { name: "Load line colours again" }).click();
  await expect(page.getByRole("alert")).toBeHidden();
  await expect.poll(() => pixels(page, TRAM_4)).toBeGreaterThan(200);
});

test("colours of another edition of the timetable are not used", async ({ page }) => {
  await page.route("**/data/colors.json", async (route) => {
    const response = await route.fetch();
    const file = (await response.json()) as object;
    await route.fulfill({ response, json: { ...file, feedVersion: "20251213" } });
  });
  await openAtlas(page, ZURICH);
  await expect(page.getByRole("alert")).toContainText("Line colours could not be loaded");
});
