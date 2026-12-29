import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { clock, openAtlas, service } from "./helpers";

// A Wednesday during school term, at the busiest time for the simulated cars.
const EVENING = "t=2027-01-13T17:30";
const BADEN = "map=13.60/47.4730/8.3050";

const car = (page: Page) => page.getByRole("region", { name: "Simulated car" });
const road = (page: Page) => page.getByRole("region", { name: "Selected road" });
const resident = (page: Page) => page.getByRole("region", { name: "Fictional resident" });
const status = (page: Page) => page.getByTestId("car-now");
const counts = (page: Page) => page.getByTestId("cars-now");
const follow = (page: Page) => page.getByRole("button", { name: "Follow a driver" });
const seek = (page: Page, minute: number) =>
  page.getByRole("slider", { name: "Time of day" }).fill(String(minute * 60_000));
const minuteOf = (text: string) => {
  const [hour = 0, minute = 0] = text.split(":").map(Number);
  return hour * 60 + minute;
};

async function openRoads(page: Page, hash = `#${BADEN}&${EVENING}&roads=free`): Promise<void> {
  await openAtlas(page, hash);
  await expect(counts(page)).toContainText(/Cars on the road[1-9]/);
  await expect(counts(page)).not.toContainText("Loading");
}

/** Clicks along a line until the inspector of a road opens. */
async function clickRoad(page: Page): Promise<void> {
  for (let x = 620; x < 900; x += 6) {
    await page.mouse.click(x, 520);
    if (await road(page).isVisible()) return;
  }
  throw new Error("no road found");
}

test("a driver is followed, rewound, and is the same resident with the same trip", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (request) => requests.push(new URL(request.url()).pathname));
  await openRoads(page);
  await follow(page).click();
  await expect(car(page).getByRole("heading", { name: /^Car \d{4}$/ })).toBeFocused();
  await expect(status(page)).toHaveText(/^(Driving|Waiting at a junction), .* of /);
  const button = car(page).getByRole("button", { name: "Follow" });
  await expect(button).toHaveAttribute("aria-pressed", "true");
  const url = page.url();
  expect(url).toMatch(/sel=car:\w+\/\d+/);

  // Forwards and back to the same moment, to the same state.
  const before = await status(page).textContent();
  await seek(page, minuteOf("17:33"));
  await expect(status(page)).not.toHaveText(before ?? "");
  await seek(page, minuteOf("17:30"));
  await expect(status(page)).toHaveText(before ?? "");

  // Play a while. The camera goes along until Escape.
  await page.getByRole("combobox", { name: "Speed" }).selectOption("30");
  await page.getByRole("button", { name: "Play" }).click();
  await expect(status(page)).not.toHaveText(before ?? "");
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(button).toHaveAttribute("aria-pressed", "false");

  // The resident is on the way with the same trip at the same time.
  await seek(page, minuteOf("17:30"));
  const driver = await car(page)
    .getByRole("button", { name: /^Synth-/ })
    .first()
    .textContent();
  await car(page).getByRole("button", { name: "View resident" }).click();
  await expect(resident(page).getByRole("heading").first()).toHaveText(driver ?? "");
  await expect(page.getByTestId("person-now")).toContainText("17:30: On the way");
  await expect(page.getByTestId("drive-now")).toHaveText(before ?? "");
  await expect(clock(page)).toHaveText("17:30:00");
  await resident(page)
    .getByRole("button", { name: /^Show car/ })
    .click();
  await expect(status(page)).toHaveText(before ?? "");

  // Nothing but files of this site was asked for: no routing service.
  expect(requests.filter((path) => /route|osrm|table\/v1/.test(path))).toEqual([]);
  expect(requests.filter((path) => path.includes("roads")).length).toBeGreaterThan(3);
});

test("the car arrives where the next drive starts, and returns another way", async ({ page }) => {
  await openRoads(page);
  await follow(page).click();
  await expect(status(page)).toHaveText(/^(Driving|Waiting)/);
  const counterpart = car(page).getByRole("button", { name: /^(Return trip|Way there), / });
  const there = await car(page).locator(".facts").innerText();
  const from = /From\s+(.+)/.exec(there)?.[1] ?? "?";
  const to = /To\s+(.+)/.exec(there)?.[1] ?? "?";
  await car(page).getByRole("button", { name: "Go to arrival" }).click();
  await expect(status(page)).toHaveAttribute("data-state", /early|parked/);
  await counterpart.click();
  await expect(car(page).locator(".facts")).toContainText(`From${to}`);
  await expect(car(page).locator(".facts")).toContainText(`To${from}`);
  await car(page)
    .getByText(/^Route in words/)
    .click();
  expect(await car(page).locator(".pieces li").count()).toBeGreaterThan(1);
});

test("a road shows its two directions, and a count for each", async ({ page }) => {
  await openRoads(page, `#map=16.00/47.4730/8.3050&${EVENING}&roads=free,nocars`);
  await clickRoad(page);
  const use = page.getByTestId("road-use");
  await expect(use).toContainText(/On this piece now\d+ simulated cars?/);
  await expect(use).toContainText(/Entries in the last 15 min\d+/);
  await expect(use).toContainText(/Driven in the last 15 min/);
  await expect(road(page)).toContainText("This is not a traffic count.");
  await expect(road(page).getByRole("link", { name: "OpenStreetMap" })).toBeVisible();
  const piece = await use.getByText(/^\d+\/\d+-\d+$/).textContent();
  await expect(page).toHaveURL(/sel=carroad/);
  const before = page.url();
  await road(page).getByRole("button", { name: "Show the other direction" }).click();
  const [way, ends] = (piece ?? "").split("/");
  await expect(use).toContainText(`${way}/${ends?.split("-").reverse().join("-")}`);
  await expect(page).not.toHaveURL(before);
  await expect(page).toHaveURL(/sel=carroad:\w+\/\d+/);
  // The link leads back to the same road.
  await page.reload();
  await expect(use).toContainText(`${way}/${ends?.split("-").reverse().join("-")}`);
});

test("the second run keeps time, place and car, and says what waiting costs", async ({ page }) => {
  await openRoads(page, `#map=13.00/47.4640/8.2900&t=2027-01-13T17:25&roads=limited`);
  await expect(counts(page)).toContainText(/Waiting at the Baregg tunnel[1-9]/);
  const link = page.url();
  await page.getByRole("radio", { name: "Free flow" }).check();
  await expect(counts(page)).not.toContainText("Waiting at the Baregg tunnel");
  await expect(clock(page)).toHaveText("17:25:00");
  await expect(page).toHaveURL(/roads=free/);
  expect(page.url().split("&").slice(0, 2)).toEqual(link.split("&").slice(0, 2));
  await expect(page.getByTestId("comparison")).toContainText(/Completed drives([\d']+) and \1/);

  // The same car goes along from one run to the other, and so does its driver.
  await follow(page).click();
  const name = await car(page).getByRole("heading").first().textContent();
  await page.getByRole("radio", { name: "Limit at the Baregg tunnel" }).check();
  await expect(car(page).getByRole("heading").first()).toHaveText(name ?? "");
  const shown = await status(page).textContent();
  await car(page).getByRole("button", { name: "View resident" }).click();
  await expect(page.getByTestId("drive-run")).toContainText("Limit at the Baregg tunnel");
  await expect(page).toHaveURL(/population=present&roads=limited/);
  await page.reload();
  await expect(page.getByTestId("drive-run")).toBeVisible();
  await expect(page.getByTestId("drive-now")).toHaveText(
    (shown ?? "").replace("Waiting at a junction", "Driving"),
  );
});

test("roads answer clicks while their use is hidden, and cars leave with the weekday", async ({
  page,
}) => {
  await openRoads(page, `#map=16.00/47.4730/8.3050&${EVENING}&roads=free,nouse,nocars`);
  await expect(page.getByText("Simulated cars · Free flow")).toBeVisible();
  await clickRoad(page);
  await expect(page.getByTestId("road-use")).toContainText(/Entries in the last 15 min\d+/);
  await page.getByLabel("Date").fill("2027-01-16");
  await expect(page.getByText("Simulated cars · nobody drives on this day")).toBeVisible();
  await expect(page.getByTestId("road-use")).toContainText("No model for this day");
});

test("cars change neither the timetable nor the population", async ({ page }) => {
  await openAtlas(page, `#${BADEN}&${EVENING}&population=present`);
  const people = page.getByRole("figure", { name: "What the fictional residents do now" });
  const before = await people.textContent();
  await page.getByRole("button", { name: "Roads", exact: true }).click();
  await expect(counts(page)).toContainText(/Cars on the road[1-9]/);
  await page.getByRole("checkbox", { name: "Scheduled vehicles" }).check();
  await page.getByRole("checkbox", { name: "Fictional walkers" }).check();
  await expect(clock(page)).toHaveText("17:30:00");
  await expect(page).toHaveURL(/roads=free,vehicles,walkers/);
  await page.getByRole("button", { name: "Population", exact: true }).click();
  expect(await people.textContent()).toBe(before);
  await page.getByRole("button", { name: "Map", exact: true }).click();
  await expect(page.locator(".layer-row", { hasText: "Buses" })).toContainText("running");
  await expect(clock(page)).toHaveText("17:30:00");
  await expect(service(page)).toBeHidden();
});

test("outside the region, on a weekend and at night there is an answer", async ({ page }) => {
  await openRoads(page, `#map=12.00/46.9480/7.4474&${EVENING}&roads=free`);
  await expect(page.getByTestId("roads-outside")).toHaveText(
    "Roads mapped · No simulated trips for this area.",
  );
  await page.getByRole("button", { name: "Busiest minute in Aargau" }).click();
  await expect(page.getByTestId("roads-outside")).toBeHidden();
  await page.getByLabel("Date").fill("2027-01-16");
  await expect(page.getByText(/Nobody drives/)).toBeVisible();
  await expect(follow(page)).toBeDisabled();
  await page.getByRole("button", { name: "Go to the next modelled day" }).click();
  await seek(page, 3 * 60);
  await expect(counts(page)).toContainText("Cars on the road0");
  await follow(page).click();
  await expect(status(page)).toHaveText(/^Parked in .*\. Leaves at 0/);
  await car(page)
    .getByRole("button", { name: /^Go to departure/ })
    .click();
  await expect(status(page)).toHaveText(/^Driving/);
});

test("a part of the day that fails does not take the rest along", async ({ page }) => {
  let broken = true;
  await page.route("**/roads-16.bin", (route) => (broken ? route.abort() : route.continue()));
  await openAtlas(page, `#${BADEN}&t=2027-01-13T12:30&roads=free`);
  await expect(counts(page)).toContainText(/Vehicle-km in 15 min[1-9]/);
  await seek(page, minuteOf("17:30"));
  await expect(page.getByRole("alert")).toContainText("a part of the day could not be loaded");
  await seek(page, minuteOf("12:30"));
  await expect(counts(page)).toContainText(/Vehicle-km in 15 min[1-9]/);
  broken = false;
  await page.getByRole("button", { name: "Load again" }).click();
  await seek(page, minuteOf("17:30"));
  await expect(counts(page)).toContainText(/Vehicle-km in 15 min[1-9]/);
  await expect(page.getByRole("alert")).toBeHidden();
});

test("fast seeks end at the state of the last one", async ({ page }) => {
  await openRoads(page);
  const expected = await counts(page).textContent();
  for (let step = 0; step < 30; step++) await seek(page, (step * 397) % 1440);
  await seek(page, minuteOf("17:30"));
  await expect(counts(page)).toHaveText(expected ?? "");
});

test("without the drives, the atlas goes on", async ({ page }) => {
  await page.route("**/roads.json", (route) => route.fulfill({ status: 503 }));
  await openAtlas(page, `#${EVENING}&roads=free`);
  await expect(page.getByRole("alert")).toContainText("simulated cars could not be loaded");
  await page.getByRole("button", { name: "Map", exact: true }).click();
  await expect(page.locator(".layer-row", { hasText: "Trains" })).toContainText("running");
});

test("roads are not loaded before they are asked for", async ({ page }) => {
  const files: string[] = [];
  page.on("request", (request) => files.push(new URL(request.url()).pathname));
  await openAtlas(page, `#${EVENING}`);
  await page.getByRole("button", { name: "Population", exact: true }).click();
  await expect(page.getByTestId("model-day")).toBeVisible();
  expect(files.filter((path) => /roads/.test(path))).toEqual([]);
});

for (const scheme of ["light", "dark"] as const) {
  test(`panel, car, road and explanation are accessible, ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openRoads(page);
    await follow(page).click();
    await expect(status(page)).toBeVisible();
    const check = async () => {
      const { violations } = await new AxeBuilder({ page }).exclude(".map").analyze();
      expect(violations).toEqual([]);
    };
    await check();
    await page.getByRole("button", { name: "How the cars are made" }).click();
    await expect(page.getByRole("dialog", { name: "How the cars are made" })).toBeVisible();
    await check();
  });
}

test("the route of a car that has not left yet comes into view when it arrives", async ({
  page,
}) => {
  await openAtlas(page, "#map=16.00/47.4730/8.3050&t=2027-01-13T00:30&roads=free");
  await expect(follow(page)).toBeEnabled();
  await follow(page).click();
  await expect(status(page)).toHaveText(/^Parked in/);
  await expect(page).not.toHaveURL(/map=16\.00\/47\.4730\/8\.3050/);
});

test("with less motion the route is shown instead of following", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openRoads(page);
  await follow(page).click();
  await expect(status(page)).toHaveText(/^(Driving|Waiting)/);
  await expect(car(page).getByRole("button", { name: "Follow" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
});
