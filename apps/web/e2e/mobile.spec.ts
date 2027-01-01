import { expect, test } from "@playwright/test";
import {
  clock,
  inspector,
  openAtlas,
  openPlayback,
  search,
  selectVehicle,
  service,
  hasCars,
} from "./helpers";
import { HAMLET, service as federal } from "../tests/buildings/fixture";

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

  await selectVehicle(page, 0, 64); // Bus 51 towards Wangen at 07:43.
  await expect(service(page).getByRole("button", { name: "Follow" })).toBeInViewport();
  const sheet = await service(page).boundingBox();
  const bar = await page.getByRole("region", { name: "Timetable playback" }).boundingBox();
  expect((sheet?.y ?? 0) + (sheet?.height ?? 0)).toBeLessThanOrEqual((bar?.y ?? 0) + 1);
  for (const button of await page.locator(".playback button, .playback select").all()) {
    await expect(button).toBeInViewport({ ratio: 1 });
  }
});

test("shows the population on a phone, with the sheet below the map", async ({ page }) => {
  await openAtlas(page, "#t=2027-01-13T07:42&population=present");
  const handle = page.getByRole("button", { name: "Population" });
  await handle.click();
  await expect(page.getByTestId("model-day")).toBeInViewport();
  await page.getByRole("radio", { name: "At work" }).check();
  await expect(page).toHaveURL(/population=work/);
  await handle.first().click();

  await search(page, "Lausanne");
  await expect(inspector(page).getByTestId("present-now")).toBeInViewport();
  const sheet = await inspector(page).boundingBox();
  expect(sheet?.height).toBeLessThan(844 / 2);
  await expect(page.getByText("Modelled weekday · fictional residents")).toBeInViewport();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});

test("follows a fictional walker on a phone", async ({ page }) => {
  await openAtlas(page, "#t=2027-01-13T07:42&population=present");
  await page.getByRole("button", { name: "Population" }).first().click();
  await page.getByRole("button", { name: "Random walker" }).click();
  const person = page.getByRole("region", { name: "Fictional resident" });
  await expect(person.getByTestId("walk-now")).toHaveText(/^Walking/);
  await person.getByRole("button", { name: "Follow" }).scrollIntoViewIfNeeded();
  await person.getByRole("button", { name: "Follow" }).click();
  await expect(person.getByRole("button", { name: "Follow" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const sheet = await person.boundingBox();
  expect(sheet?.height).toBeLessThan(844 / 2);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});

test("follows a driver on a phone and reads the use of a road", async ({ page }) => {
  test.skip(!hasCars, "public/data/full is not in Git. `pnpm data:build` makes it.");
  await openAtlas(page, "#map=13.00/47.4730/8.3050&t=2027-01-13T17:30&roads=jams");
  await page.getByRole("button", { name: "Roads" }).first().click();
  await expect(page.getByTestId("cars-now")).toContainText(/Cars on the road[1-9]/);
  await expect(page.getByRole("list", { name: /^Simulated cars per direction/ })).toBeVisible();
  await page.getByRole("button", { name: "Follow a driver" }).click();
  const car = page.getByRole("region", { name: "Simulated car" });
  await expect(car.getByTestId("car-now")).toHaveText(/^(Driving|Waiting)/);
  await expect(car.getByRole("button", { name: "Follow" })).toHaveAttribute("aria-pressed", "true");
  const sheet = await car.boundingBox();
  expect(sheet?.height).toBeLessThan(844 / 2);
  await expect(page.getByText("Simulated cars · With jams")).toBeInViewport();
  await expect(page.getByRole("link", { name: "OpenStreetMap contributors" })).toBeInViewport();
  await car.getByRole("button", { name: "View resident" }).click();
  await expect(page.locator(".drive-list li[aria-current=step]")).toHaveCount(1);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});

test("runs a Scenario Lab cancellation on a phone without horizontal overflow", async ({
  page,
}) => {
  await openAtlas(page, "#t=2027-01-13T07:30");
  await page.getByRole("button", { name: "Map layers" }).click();
  await page.getByRole("button", { name: "Scenarios", exact: true }).click();
  await expect(page.getByTestId("scenario-target-preview")).toBeVisible();
  await page.getByRole("button", { name: "Run scenario" }).click();
  const rider = page.getByRole("region", { name: "Scenario rider comparison" });
  await expect(rider).toBeVisible();
  const sheet = await rider.boundingBox();
  expect(sheet?.height).toBeLessThan(844 / 2);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});

test("shows the regional impact of a scenario on a phone", async ({ page }) => {
  await openAtlas(page, "#t=2027-01-13T06:53");
  await page.getByRole("button", { name: "Map layers" }).click();
  await page.getByRole("button", { name: "Scenarios", exact: true }).click();
  await page.getByRole("button", { name: "Run scenario" }).click();
  await page
    .getByRole("region", { name: "Scenario rider comparison" })
    .getByRole("button", { name: "Close details" })
    .click();
  await page.getByRole("button", { name: "Scenario Lab", exact: true }).click();
  await page.getByRole("button", { name: /^Regional impact/ }).click();
  await expect(page.getByTestId("impact-headline")).toContainText("station areas");
  await expect(page.getByTestId("impact-scenario")).toBeInViewport();

  await page.locator(".impact-table").getByRole("button", { name: "Baden", exact: true }).click();
  const details = page.getByRole("region", { name: "Regional impact details" });
  await expect(details).toBeVisible();
  const sheet = await details.boundingBox();
  expect(sheet?.height).toBeLessThan(844 / 2);
  await details.getByRole("button", { name: "Show evidence" }).click();
  await details.locator(".related button").first().click();
  await expect(details.getByText("Missed train")).toBeVisible();
  await expect(page.getByText("© swisstopo")).toBeInViewport();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});

test("shows buildings on a phone, with touch and after turning it", async ({ page }) => {
  await page.route("https://3d.geo.admin.ch/**", (route) => {
    const body = federal(route.request().url());
    const headers = { "access-control-allow-origin": "*" };
    return body
      ? route.fulfill({ headers, body: Buffer.from(body) })
      : route.fulfill({ headers, status: 404 });
  });
  await openAtlas(page, `#map=14/${HAMLET.latitude}/${HAMLET.longitude}`);
  const handle = page.getByRole("button", { name: "Map layers" });
  await handle.tap();
  await page.getByRole("checkbox", { name: "3D buildings" }).tap();
  await handle.tap();
  const notice = page.getByTestId("building-notice");
  await expect(notice).toHaveText("Zoom in to see buildings");
  await expect(notice).toBeInViewport({ ratio: 1 });
  for (let step = 0; step < 2; step++) {
    await page.getByRole("button", { name: "Zoom in" }).tap();
    await expect(page).toHaveURL(new RegExp(`map=${15 + step}`));
  }
  await expect(page.locator(".app")).toHaveAttribute("data-buildings", "visible");
  await page.getByRole("button", { name: "Tilt map" }).tap();
  await expect(page).toHaveURL(/\/0\/50/);
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.locator(".app")).toHaveAttribute("data-buildings", "visible");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Return to 2D" })).toBeInViewport({ ratio: 1 });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});
