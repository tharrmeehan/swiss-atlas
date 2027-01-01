import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { grid, inspector, openAtlas, openPlayback, search, zoomInUrl } from "./helpers";

test("opens on Switzerland without errors or third-party requests", async ({ page }) => {
  const problems: string[] = [];
  const hosts = new Set<string>();
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith("http")) hosts.add(url.host);
  });
  await openAtlas(page);
  await expect(page.getByText("© swisstopo")).toBeVisible();
  expect([...hosts]).toEqual([new URL(page.url()).host]);
  // Headless Chromium reports its slow software renderer; that is not a defect of the page.
  expect(problems.filter((text) => !/GL Driver Message|swiftshader/i.test(text))).toEqual([]);
});

test("zoom, reset and fit controls move the map", async ({ page }) => {
  await openAtlas(page, "#map=8.00/46.8000/8.2000");
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect.poll(() => zoomInUrl(page)).toBeCloseTo(9, 1);
  await page.getByRole("button", { name: "Zoom out" }).click();
  await expect.poll(() => zoomInUrl(page)).toBeCloseTo(8, 1);
  await page.getByRole("button", { name: "Show all of Switzerland" }).click();
  await expect.poll(() => zoomInUrl(page)).toBeLessThan(7.8);
});

test("north can be restored after rotating", async ({ page }) => {
  await openAtlas(page, "#map=9.00/46.9500/7.4400/40/30");
  await page.getByRole("button", { name: "Point north up" }).click();
  await expect.poll(() => page.url()).toMatch(/#map=9\.00\/46\.9500\/7\.4400$/);
});

test("dragging pans the map", async ({ page }) => {
  await openAtlas(page, "#map=9.00/46.8000/8.2000");
  await page.mouse.move(760, 450);
  await page.mouse.down();
  await page.mouse.move(560, 450, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => Number(page.url().split("/").at(-1))).toBeGreaterThan(8.3);
});

test("search leads to a place, its parent, and a link that restores it", async ({ page }) => {
  await openAtlas(page);
  await search(page, "Grindelwald");
  await expect(inspector(page).getByRole("heading", { name: "Grindelwald" })).toBeVisible();
  await expect.poll(() => zoomInUrl(page)).toBeGreaterThan(9);
  await expect(page).toHaveURL(/sel=municipality:576/);

  await page.reload();
  await expect(inspector(page).getByRole("heading", { name: "Grindelwald" })).toBeVisible();

  await inspector(page).getByRole("button", { name: "Bern" }).click();
  await expect(inspector(page).getByRole("heading", { name: "Bern" })).toBeVisible();
  await inspector(page).getByRole("button", { name: "Close details" }).click();
  await expect(inspector(page)).toBeHidden();
  await expect(page).not.toHaveURL(/sel=/);
});

test("clicking a station selects the station", async ({ page }) => {
  // The link centres the map on Bern station. The clock stands still, because a bus that passes over
  // the station takes the click. Signs of standing trains cover it and must not.
  await openPlayback(page, "#map=13.00/46.9488/7.4391&t=2027-01-13T07:42");
  await page.mouse.click(720, 450);
  await expect(inspector(page).getByRole("heading", { name: "Bern", exact: true })).toBeVisible();
  await expect(inspector(page).getByText("Passengers per day")).toBeVisible();
});

test("clicking open land selects the canton, or the commune when zoomed in", async ({ page }) => {
  await openAtlas(page, "#map=7.50/46.6000/9.6000&layers=cantons,municipalities");
  await page.mouse.click(720, 450);
  await expect(inspector(page).getByText("Canton GR")).toBeVisible();
  for (let step = 0; step < 3; step++) {
    await page.getByRole("button", { name: "Zoom in" }).click();
    await expect.poll(() => zoomInUrl(page)).toBeCloseTo(8.5 + step, 1);
  }
  await page.mouse.click(700, 430);
  await expect(inspector(page).getByText(/Commune in canton/)).toBeVisible();
});

test("a selected rail section shows infrastructure, not traffic", async ({ page }) => {
  // Lötschberg base tunnel: a long line without stations or numbered roads nearby.
  await openAtlas(page, "#map=12.00/46.4700/7.6700&layers=rail");
  const box = { x: 720, y: 450 };
  for (let offset = -300; offset <= 300; offset += 8) {
    await page.mouse.click(box.x + offset, box.y);
    if (await inspector(page).isVisible()) break;
  }
  await expect(inspector(page).getByText("Railway section")).toBeVisible();
  await expect(inspector(page).getByText(/neither timetables nor train positions/)).toBeVisible();
});

test("a bus stop can be selected from the map", async ({ page }) => {
  // Stops exist only in the tiles, so this also checks their contract against real data.
  await openAtlas(page, "#map=15.00/46.6243/8.0413&layers=stops");
  for (const [dx, dy] of grid(260, 24)) {
    await page.mouse.click(720 + dx, 450 + dy);
    if (await inspector(page).isVisible()) break;
  }
  await expect(inspector(page).getByText("Stop in Grindelwald")).toBeVisible();
  await expect(inspector(page).getByText("Stop number")).toBeVisible();
});

test("focus follows a chosen place and returns to the map", async ({ page }) => {
  await openAtlas(page);
  await search(page, "Lugano");
  await expect(inspector(page).getByRole("heading", { name: "Lugano" })).toBeFocused();
  await inspector(page).getByRole("button", { name: "Close details" }).click();
  await expect(page.locator(".maplibregl-canvas")).toBeFocused();
});

test("starts when the browser blocks site data", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get: () => {
        throw new DOMException("denied", "SecurityError");
      },
    });
  });
  await openAtlas(page);
  await page.getByRole("button", { name: "Dark map" }).click();
  await expect(page.getByRole("button", { name: "Light map" })).toBeVisible();
});

for (const width of [768, 1024]) {
  test(`a chosen canton is fully visible at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 768 });
    await openAtlas(page);
    await search(page, "Graubünden");
    await expect.poll(() => zoomInUrl(page)).toBeGreaterThan(6.6);
  });
}

test("layers can be toggled repeatedly and keep the selection", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openAtlas(page, "#sel=canton:23");
  const rail = page.getByRole("checkbox", { name: "Railways" });
  for (let round = 0; round < 6; round++) await rail.click();
  await expect(rail).toBeChecked();
  await rail.uncheck();
  await page.getByRole("checkbox", { name: "Population density" }).check();
  await expect(page).toHaveURL(/layers=(?!.*rail)[^&]*density/);
  await expect(inspector(page).getByRole("heading", { name: "Valais" })).toBeVisible();
  await page.getByRole("button", { name: "Restore default layers" }).click();
  await expect(rail).toBeChecked();
  await expect(page).not.toHaveURL(/layers=/);
  expect(errors).toEqual([]);
});

test("shows simplified cantons when map tiles fail, and recovers", async ({ page }) => {
  await page.route("**/geography.pmtiles", (route) => route.abort());
  await openAtlas(page);
  await expect(page.getByRole("alert")).toContainText("simplified cantons");
  await search(page, "Zermatt");
  await expect(inspector(page).getByRole("heading", { name: "Zermatt" })).toBeVisible();

  await page.unroute("**/geography.pmtiles");
  // The header is the first part of the archive; tiles follow only if it was read again.
  const tile = page.waitForResponse(
    (response) =>
      response.url().endsWith("geography.pmtiles") &&
      response.status() === 206 &&
      !response.request().headers().range?.startsWith("bytes=0-"),
  );
  await page.getByRole("button", { name: "Load map again" }).click();
  await tile;
  await expect(page.getByRole("alert")).toBeHidden();
});

test("names the affected layers when only transport tiles fail", async ({ page }) => {
  await page.route("**/mobility.pmtiles", (route) => route.fulfill({ status: 503 }));
  await openAtlas(page);
  await expect(page.getByRole("alert")).toContainText("Rail, stations and roads");
  await expect(page.getByText("Could not be loaded").first()).toBeVisible();
});

test("an unreachable relief service leaves the map intact", async ({ page }) => {
  await page.route("https://wmts.geo.admin.ch/**", (route) => route.abort());
  await openAtlas(page);
  await page.getByRole("checkbox", { name: "Terrain relief" }).check();
  await expect(page.getByRole("checkbox", { name: "Terrain relief" })).toHaveAccessibleDescription(
    "Could not be loaded",
  );
  await expect(page.getByRole("alert")).toBeHidden();
});

test("search recovers after the place index fails", async ({ page }) => {
  let fail = true;
  await page.route("**/index.json", (route) =>
    fail ? route.fulfill({ status: 500 }) : route.continue(),
  );
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("search is off");
  fail = false;
  await page.getByRole("button", { name: "Load places again" }).click();
  await search(page, "Basel SBB");
  await expect(inspector(page).getByRole("heading", { name: "Basel SBB" })).toBeVisible();
});

test("explains itself without WebGL and still answers searches", async ({ page }) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = () => null;
  });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "This browser cannot draw the map" }),
  ).toBeVisible();
  await search(page, "Lugano");
  await expect(inspector(page).getByRole("heading", { name: "Lugano" })).toBeVisible();
});

test("a link to a place that does not exist opens the plain map", async ({ page }) => {
  await openAtlas(page, "#sel=municipality:999999&map=nonsense");
  await expect(inspector(page)).toBeHidden();
});

test("opening another atlas link in the same tab shows that place", async ({ page }) => {
  await openAtlas(page, "#sel=canton:1");
  await page.evaluate(() => {
    window.location.hash = "#sel=canton:21";
  });
  await expect(inspector(page).getByRole("heading", { name: "Ticino" })).toBeVisible();
});

test("sources list licence and dates for every dataset", async ({ page }) => {
  await openAtlas(page);
  const catalog = (await (await page.request.get("/data/catalog.json")).json()) as {
    datasets: unknown[];
  };
  const sources = catalog.datasets.length;
  expect(sources).toBeGreaterThan(30);
  await page.getByRole("button", { name: "Data and sources" }).click();
  const dialog = page.getByRole("dialog", { name: "Data and sources" });
  // Every source of the catalog, and the relief and the buildings, which their publisher sends.
  await expect(dialog.getByText("Licence", { exact: true })).toHaveCount(sources);
  await expect(dialog.getByRole("article")).toHaveCount(sources + 2);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

for (const theme of ["Dark map", "Light map"] as const) {
  test(`has no detectable accessibility violations after choosing ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme === "Dark map" ? "light" : "dark" });
    await openAtlas(page, "#sel=municipality:261");
    await page.getByRole("button", { name: theme }).click();
    await expect(inspector(page)).toBeVisible();
    const closed = await new AxeBuilder({ page }).exclude(".map").analyze();
    expect(closed.violations).toEqual([]);
    await page.getByRole("combobox", { name: "Search places" }).fill("Bern");
    const searching = await new AxeBuilder({ page }).include(".search").analyze();
    expect(searching.violations).toEqual([]);
  });
}
