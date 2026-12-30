import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { clock, hasCars, openAtlas } from "./helpers";

// A Wednesday during school term, when many simulated cars are on the road.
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
/** Cars on the road, as the panel says. */
const driving = async (page: Page) =>
  Number(
    /Cars on the road([\d’']+)/
      .exec((await counts(page).textContent()) ?? "")?.[1]
      ?.replace(/\D/g, ""),
  );

async function openRoads(page: Page, hash = `#${BADEN}&${EVENING}&roads=jams`): Promise<void> {
  await openAtlas(page, hash);
  await expect(counts(page)).toContainText(/Cars on the road[1-9]/);
}

/** Clicks along a line until the inspector of a road opens. */
async function clickRoad(page: Page): Promise<void> {
  for (let x = 620; x < 900; x += 6) {
    await page.mouse.click(x, 520);
    if (await road(page).isVisible()) return;
  }
  throw new Error("no road found");
}

test("a copy without the cars says so, and the atlas goes on", async ({ page }) => {
  await page.route("**/full/**", (route) => route.fulfill({ status: 404 }));
  await openAtlas(page, `#${EVENING}&roads=jams`);
  await expect(page.getByText("Simulated cars · not part of this copy")).toBeVisible();
  await expect(page.locator(".roads-panel")).toContainText("not part of this copy of the atlas");
  await page.getByRole("button", { name: "Map", exact: true }).click();
  await expect(page.locator(".layer-row", { hasText: "Trains" })).toContainText("running");
});

test.describe("with the cars of the country", () => {
  test.skip(!hasCars, "public/data/full is not in Git. `pnpm data:build` makes it.");

  test("a driver is followed, rewound, and is a resident with the same drive", async ({ page }) => {
    const requests: string[] = [];
    page.on("request", (request) => requests.push(request.url()));
    await openRoads(page);
    await follow(page).click();
    await expect(status(page)).toHaveText(
      /^(Driving|Waiting at a junction|Waiting in a jam), .* of /,
    );
    const button = car(page).getByRole("button", { name: "Follow" });
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(page).toHaveURL(/sel=car:\w+\/\d+/);

    // Away and back to the same moment, to the same state.
    const before = (await status(page).textContent()) ?? "";
    await seek(page, minuteOf("17:33"));
    await expect(status(page)).not.toHaveText(before);
    await seek(page, minuteOf("17:30"));
    await expect(status(page)).toHaveText(before);

    // Play a while. The camera goes along until Escape.
    await page.getByRole("combobox", { name: "Speed" }).selectOption("30");
    await page.getByRole("button", { name: "Play" }).click();
    await expect(status(page)).not.toHaveText(before);
    await page.getByRole("button", { name: "Pause" }).click();
    await page.keyboard.press("Escape");
    await expect(button).toHaveAttribute("aria-pressed", "false");

    // The link leads to the same car.
    await seek(page, minuteOf("17:30"));
    await expect(page).toHaveURL(/t=2027-01-13T17:30/);
    await page.reload();
    await expect(status(page)).toHaveText(before);

    const driver = await car(page).locator(".facts .link-button").first().textContent();
    await car(page).getByRole("button", { name: "View resident" }).click();
    await expect(resident(page).getByRole("heading").first()).toHaveText(driver ?? "");
    await expect(page.getByTestId("person-now")).toContainText("17:30");
    await expect(resident(page).locator(".drive-list li[aria-current=step]")).toHaveCount(1);
    await expect(clock(page)).toHaveText("17:30:00");
    await resident(page).getByRole("button", { name: "Show the simulated car" }).click();
    await expect(status(page)).toHaveText(before);

    // Nothing but files of this site was asked for: no routing service.
    const host = new URL(page.url()).host;
    expect(requests.filter((url) => /^http/.test(url) && new URL(url).host !== host)).toEqual([]);
  });

  test("free roads keep time, place and car, and need no more time than jams", async ({ page }) => {
    await openRoads(page);
    await expect(counts(page)).toContainText(/Waiting in jams[1-9]/);
    const jammed = await driving(page);
    await follow(page).click();
    const name = (await car(page).getByRole("heading").first().textContent()) ?? "";
    await expect(status(page)).toHaveText(/ of /);
    const link = page.url();
    await page.getByRole("radio", { name: "Free roads" }).check();
    await expect(page).toHaveURL(/roads=free/);
    await expect(counts(page)).not.toContainText("Waiting in jams");
    // The same cars start at the same time, so without jams fewer are still on the road.
    await expect.poll(() => driving(page)).toBeLessThan(jammed);
    expect(await driving(page)).toBeGreaterThan(0);
    await expect(clock(page)).toHaveText("17:30:00");
    await expect(car(page).getByRole("heading").first()).toHaveText(name);
    expect(page.url().split("&")[0]).toBe(link.split("&")[0]);
    await expect(page.getByTestId("extra-time")).toHaveText(/^(Nothing|\d)/);
  });

  test("a road shows its two directions, and a count for each", async ({ page }) => {
    await openRoads(page, `#map=16.00/47.4730/8.3050&${EVENING}&roads=jams,nocars`);
    await clickRoad(page);
    const use = page.getByTestId("road-use");
    await expect(use).toContainText(/Cars from 17:00 to 18:00\d/);
    await expect(use).toContainText("Average wait at its end now");
    await expect(road(page)).toContainText("This is not a traffic count.");
    await expect(road(page).getByRole("link", { name: "OpenStreetMap" })).toBeVisible();
    const [way, ends] = ((await use.locator("code").textContent()) ?? "").split("/");
    await road(page).getByRole("button", { name: "Show the other direction" }).click();
    const other = `${way}/${ends?.split("-").reverse().join("-")}`;
    await expect(use.locator("code")).toHaveText(other);
    await expect(page).toHaveURL(/sel=carroad:\w+\/\d+/);
    await page.reload();
    await expect(use.locator("code")).toHaveText(other);
  });

  test("the colours of roads change their meaning, or go away", async ({ page }) => {
    await openRoads(page);
    await expect(page.getByRole("list", { name: /^Simulated cars per direction/ })).toBeVisible();
    await page.getByRole("radio", { name: "Waiting in jams" }).check();
    await expect(
      page.getByRole("list", { name: "Average wait at the end of a road" }),
    ).toBeVisible();
    await expect(page).toHaveURL(/roads=jams,wait/);
    await page.getByRole("radio", { name: "Nothing" }).check();
    await expect(page).toHaveURL(/roads=jams,plain/);
    await expect(page.locator(".use-scale")).toBeHidden();
  });

  test("at night and on a weekend there is an answer", async ({ page }) => {
    await openRoads(page);
    await page.getByRole("button", { name: "Busiest minute of the day" }).click();
    await expect.poll(() => driving(page)).toBeGreaterThan(100_000);
    await page.getByLabel("Date").fill("2027-01-16");
    await expect(page.getByText("Simulated cars · nobody drives on this day")).toBeVisible();
    await expect(follow(page)).toBeDisabled();
    await page.getByRole("button", { name: "Go to the next modelled day" }).click();
    await seek(page, minuteOf("01:30"));
    await expect(counts(page)).toContainText("Cars on the road0");
  });

  test("an hour that fails is unknown, not empty, and can be loaded again", async ({ page }) => {
    let broken = true;
    await page.route("**/cars-17.bin", (route) => (broken ? route.abort() : route.continue()));
    await openRoads(page, `#${BADEN}&t=2027-01-13T12:30&roads=jams`);
    await seek(page, minuteOf("17:30"));
    await expect(page.locator(".roads-panel").getByRole("alert")).toContainText(
      "could not be loaded",
    );
    await expect(counts(page)).toContainText("Cars on the roadNot loaded");
    broken = false;
    await page.getByRole("button", { name: "Load again" }).click();
    await expect(counts(page)).toContainText(/Cars on the road[1-9]/);
  });

  test("fast seeks end at the state of the last one", async ({ page }) => {
    await openRoads(page);
    const expected = (await counts(page).textContent()) ?? "";
    for (let step = 0; step < 12; step++) await seek(page, (step * 397) % 1440);
    await seek(page, minuteOf("17:30"));
    await expect(counts(page)).toHaveText(expected);
  });

  test("cars change neither the clock nor the population", async ({ page }) => {
    await openAtlas(page, `#${BADEN}&${EVENING}&population=present`);
    const people = page.getByRole("figure", { name: "What the fictional residents do now" });
    const before = (await people.textContent()) ?? "";
    await page.getByRole("button", { name: "Roads", exact: true }).click();
    await expect(counts(page)).toContainText(/Cars on the road[1-9]/);
    await page.getByRole("checkbox", { name: "Scheduled vehicles" }).check();
    await expect(clock(page)).toHaveText("17:30:00");
    await page.getByRole("button", { name: "Population", exact: true }).click();
    await expect(people).toHaveText(before);
  });

  test("cars are not loaded before they are asked for", async ({ page }) => {
    const files: string[] = [];
    page.on("request", (request) => files.push(new URL(request.url()).pathname));
    await openAtlas(page, `#${EVENING}`);
    await page.getByRole("button", { name: "Population", exact: true }).click();
    await expect(page.getByTestId("model-day")).toBeVisible();
    expect(files.filter((path) => /\/full\/(cars|use|network|delays|people)/.test(path))).toEqual(
      [],
    );
  });

  for (const scheme of ["light", "dark"] as const) {
    test(`panel, car and explanation are accessible, ${scheme}`, async ({ page }) => {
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
});
