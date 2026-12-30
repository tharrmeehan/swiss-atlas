import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { clock, inspector, openAtlas, openPlayback, search } from "./helpers";

// A Wednesday during school term.
const MORNING = "t=2027-01-13T07:42";

const resident = (page: Page) => page.getByRole("region", { name: "Fictional resident" });
const slider = (page: Page) => page.getByRole("slider", { name: "Time of day" });
const seek = (page: Page, hour: number, minute = 0) =>
  slider(page).fill(String((hour * 60 + minute) * 60_000));
const composition = (page: Page) =>
  page.getByRole("figure", { name: "What the fictional residents do now" });

/** The population is on the map and in the panel. */
async function openPopulation(page: Page, hash: string): Promise<void> {
  await openAtlas(page, hash);
  await expect(page.getByTestId("model-day")).toBeAttached();
}

/** Numbers of the composition, in the order home, work, education, errands, leisure, way. */
async function counts(page: Page): Promise<number[]> {
  const texts = await composition(page).getByRole("definition").allTextContents();
  return texts.map((text) => Number((text.split(" ")[0] ?? "").replaceAll(/\D/g, "")));
}
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

test("loads the population only when it is opened", async ({ page }) => {
  const files: string[] = [];
  page.on("request", (request) => files.push(new URL(request.url()).pathname));
  await openPlayback(page, `#${MORNING}`);
  expect(files.filter((path) => path.includes("population"))).toEqual([]);
  await page.getByRole("button", { name: "Population", exact: true }).click();
  await expect(page.getByTestId("model-day")).toHaveText("Modelled weekday, 07:42");
  expect(files.filter((path) => path.includes("population"))).toHaveLength(2);
  await expect(page).toHaveURL(/population=present/);
  await expect(page.getByText("Modelled weekday · fictional residents")).toBeVisible();
  await expect(page.getByText("None of them exists")).toBeVisible();
});

test("the day changes the map and the counts, and loses nobody", async ({ page }) => {
  await openPopulation(page, `#${MORNING}&population=change,none`);
  const map = page.getByTestId("map");
  const morning = await counts(page);
  const picture = await map.screenshot();
  await seek(page, 2);
  await expect.poll(() => counts(page)).not.toEqual(morning);
  const night = await counts(page);
  expect(night[1]).toBe(0);
  // Each number is rounded to ten people.
  expect(Math.abs(sum(night) - sum(morning))).toBeLessThanOrEqual(60);
  await expect.poll(async () => (await map.screenshot()).equals(picture)).toBe(false);

  await seek(page, 7, 42);
  await expect.poll(() => counts(page)).toEqual(morning);
});

test("playing shows the same states as seeking", async ({ page }) => {
  await openPopulation(page, "#t=2027-01-13T07:00&population=present");
  await page.getByRole("combobox", { name: "Speed" }).selectOption("300");
  await page.getByRole("button", { name: "Play" }).click();
  await expect(clock(page)).toHaveText(/^07:[1-5]/);
  await page.getByRole("button", { name: "Pause" }).click();
  const [hour = 0, minute = 0] = ((await clock(page).textContent()) ?? "").split(":").map(Number);
  await expect(page.getByTestId("model-day")).toContainText(
    `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
  );
  const played = await counts(page);
  await seek(page, 22);
  await expect.poll(() => counts(page)).not.toEqual(played);
  await seek(page, hour, minute);
  await expect.poll(() => counts(page)).toEqual(played);
});

test("a commune shows published and modelled people, and leads to a fictional resident", async ({
  page,
}) => {
  await openPopulation(page, `#${MORNING}&population=present`);
  await search(page, "Winterthur");
  const present = inspector(page).getByTestId("present-now");
  await expect(present).toContainText("fewer than live here");
  await expect(inspector(page).getByText("Permanent residents on 31 December 2024")).toBeVisible();
  await expect(inspector(page).getByText("Modelled", { exact: true })).toBeVisible();
  const partner = inspector(page)
    .getByRole("button", { name: /^Zürich ?\d/ })
    .first();
  await expect(partner).toBeVisible();

  await inspector(page)
    .getByRole("button", { name: /^Synth-/ })
    .first()
    .click();
  await expect(resident(page).getByRole("heading", { name: /^Synth-\d{6,}$/ })).toBeFocused();
  await expect(resident(page)).toContainText("This person does not exist");
  await expect(resident(page).getByText("Lives in").locator("..")).toContainText("Winterthur");
  await expect(page).toHaveURL(/sel=person:\w+\/\d+/);

  const title = await resident(page).getByRole("heading").first().textContent();
  await page.reload();
  await expect(resident(page).getByRole("heading", { name: title ?? "" })).toBeVisible();
  await expect(clock(page)).toHaveText("07:42:00");
});

test("the plan of a resident moves the shared clock and stays selected", async ({ page }) => {
  await openPopulation(page, `#${MORNING}&population=present&sel=municipality:230`);
  // A commuter can have a day off. Find the first example with an actual departure.
  for (let index = 0; index < 4; index++) {
    await inspector(page)
      .getByRole("button", { name: /^Synth-/ })
      .nth(index)
      .click();
    if (await resident(page).locator(".plan li[data-kind=trip]").count()) break;
    await resident(page).getByText("Lives in").locator("..").getByRole("button").click();
  }
  const title = await resident(page).getByRole("heading").first().textContent();
  const plan = resident(page).locator(".plan li");
  const second = plan.nth(1);
  const time = await second.locator("time").textContent();
  await second.getByRole("button").click();
  await expect(clock(page)).toHaveText(`${time ?? ""}:00`);
  await expect(resident(page).getByTestId("person-now")).toContainText("On the way from");
  await expect(second).toHaveAttribute("aria-current", "step");
  await seek(page, 3);
  await expect(resident(page).getByTestId("person-now")).toContainText("03:00: At home");
  await expect(resident(page).getByRole("heading").first()).toHaveText(title ?? "");
});

test("trips can be filtered by purpose and switched off", async ({ page }) => {
  await openPopulation(page, `#${MORNING}&population=residents,all&sel=municipality:351`);
  const map = page.getByTestId("map");
  const purpose = page.getByRole("combobox", { name: "Purpose" });
  await expect(purpose).toHaveValue("all");
  const all = await map.screenshot();
  await purpose.selectOption("Education");
  await expect.poll(async () => (await map.screenshot()).equals(all)).toBe(false);
  await expect(page).toHaveURL(/population=residents,education/);
  await expect(
    inspector(page).getByRole("heading", { name: /Modelled trips.*Education/ }),
  ).toBeVisible();
  const education = await map.screenshot();
  await purpose.selectOption("Do not show");
  await expect.poll(async () => (await map.screenshot()).equals(education)).toBe(false);
  await expect(page).toHaveURL(/population=residents,none/);
});

test("weekends and holidays have no model and say so", async ({ page }) => {
  await openPopulation(page, "#t=2027-01-16T11:00&population=present");
  await expect(page.getByTestId("model-day")).toContainText("No model for Saturdays and Sundays");
  await expect(page.getByText("Day without a model")).toBeVisible();
  await expect(composition(page)).toBeHidden();
  await page.getByRole("button", { name: "Go to the next modelled day" }).click();
  await expect(page.getByLabel("Date")).toHaveValue("2027-01-18");
  await expect(clock(page)).toHaveText("11:00:00");
  await expect(composition(page)).toBeVisible();
  await page.getByLabel("Date").fill("2027-03-26");
  await expect(page.getByTestId("model-day")).toContainText("No model for public holidays");
});

test("the timetable is untouched: same time, same counts, vehicles on request", async ({
  page,
}) => {
  await openPlayback(page, `#${MORNING}`);
  const services = () =>
    page.getByRole("group", { name: "Services" }).locator(".layer-status").allTextContents();
  const before = await services();
  await page.getByRole("button", { name: "Population", exact: true }).click();
  await expect(composition(page)).toBeVisible();
  await expect(page.getByText("Scheduled playback · estimated positions")).toBeHidden();
  await page.getByRole("checkbox", { name: "Scheduled vehicles" }).check();
  await expect(page.getByText("Scheduled playback · estimated positions")).toBeVisible();
  await expect(clock(page)).toHaveText("07:42:00");
  await page.getByRole("button", { name: "Map", exact: true }).click();
  expect(await services()).toEqual(before);
  await expect(page).not.toHaveURL(/population=/);
  await expect(page.getByRole("checkbox", { name: "Railways" })).toBeChecked();
});

test("a canton combines trips from the same origin before ranking partners", async ({ page }) => {
  await openPopulation(page, `#${MORNING}&population=present&sel=canton:19`);
  const incoming = inspector(page)
    .getByRole("heading", { name: /^To Aargau:/ })
    .locator("..");
  const partner = incoming.getByRole("button", { name: /^Zürich\s*\d/ });
  await expect(partner).toHaveCount(1);
  await expect(partner).toContainText(/1\D?7\d0/);
});

test("a click finds the commune at any zoom", async ({ page }) => {
  await openPopulation(page, `#map=7.50/46.6000/9.6000&${MORNING}&population=present,none`);
  await page.mouse.click(720, 450);
  await expect(inspector(page).getByText(/Commune in canton/)).toBeVisible();
  await expect(inspector(page).getByTestId("present-now")).toBeVisible();
});

test("a missing file is explained and can be loaded again", async ({ page }) => {
  await page.route("**/population.bin", (route) => route.fulfill({ status: 503 }));
  await openAtlas(page, `#${MORNING}&population=present`);
  await expect(page.getByRole("alert")).toContainText("population could not be loaded");
  await page.unroute("**/population.bin");
  await page.getByRole("button", { name: "Load again" }).click();
  await expect(page.getByTestId("model-day")).toHaveText("Modelled weekday, 07:42");
});

test("a link to a resident of another build selects nobody", async ({ page }) => {
  await openPopulation(page, `#${MORNING}&sel=person:00000000/17&population=present`);
  await expect(resident(page)).toBeHidden();
  await expect(page).not.toHaveURL(/sel=/);
});

test("the model explains its sources, fit and gaps", async ({ page }) => {
  await openPopulation(page, `#${MORNING}&population=present`);
  await page.getByRole("button", { name: "How the population is made" }).click();
  const dialog = page.getByRole("dialog", { name: "How the population is made" });
  await expect(dialog).toContainText("Nobody in this layer is real");
  await expect(dialog.getByRole("table", { name: "Calculated from the model" })).toContainText(
    "Work destination distribution gap",
  );
  await expect(dialog.getByRole("row", { name: /Average way to work/ })).toContainText("km");
  await expect(dialog.getByText("Commuters who live abroad", { exact: false })).toBeVisible();
  await expect(dialog.getByRole("link", { name: /Employed persons by commune/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

for (const theme of ["light", "dark"] as const) {
  test(`the population has no detectable accessibility violations (${theme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await openPopulation(page, `#${MORNING}&population=change&sel=municipality:230`);
    await expect(inspector(page).getByTestId("present-now")).toBeVisible();
    const commune = await new AxeBuilder({ page }).exclude(".map").analyze();
    expect(commune.violations).toEqual([]);
    await inspector(page)
      .getByRole("button", { name: /^Synth-/ })
      .first()
      .click();
    await expect(resident(page)).toBeVisible();
    const person = await new AxeBuilder({ page }).exclude(".map").analyze();
    expect(person.violations).toEqual([]);
    await page.getByRole("button", { name: "How the population is made" }).click();
    const model = await new AxeBuilder({ page }).include("dialog[open]").analyze();
    expect(model.violations).toEqual([]);
  });
}
