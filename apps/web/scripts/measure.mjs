/**
 * Measures the production build in headless Chromium: transfer sizes, time to a complete national
 * map, to the first vehicles, colours, the population, streets and walkers, simulated cars, frame
 * times, seeking and memory. Run `pnpm build` first, then `pnpm measure`.
 *
 * `vite preview` does not compress, so script sizes are over-the-wire upper bounds; the gzip sizes
 * a normal host would send are reported separately.
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { chromium } from "@playwright/test";

const PORT = 4175;
const RUNS = 5;
// A Wednesday morning in school term, one of the busiest moments of the year.
const MORNING = "#t=2027-01-13T07:42";
const base = `http://localhost:${PORT}/`;

const server = spawn(
  "pnpm",
  ["exec", "vite", "preview", "--port", String(PORT), "--strictPort", "--bypass-lock"],
  { stdio: "ignore", detached: true },
);
try {
  await waitForServer();
  const browser = await chromium.launch({
    // Use the GPU when there is one; software rendering would measure the CPU instead.
    args: [
      "--enable-gpu",
      "--use-angle=default",
      "--enable-unsafe-swiftshader",
      "--enable-precise-memory-info",
    ],
  });
  const cold = [];
  const warm = [];
  const throttled = [];
  const firstTrains = [];
  const allModes = [];
  let transfer;
  let renderer;
  for (let run = 0; run < RUNS; run++) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const responses = [];
    page.on("requestfinished", async (request) => {
      const { responseBodySize } = await request.sizes();
      responses.push({ path: new URL(request.url()).pathname, size: responseBodySize });
    });
    cold.push(await timeToMap(page));
    // Copy now: the listener keeps recording during the repeat visit below.
    transfer ??= [...responses];
    renderer ??= await page.evaluate(() => {
      const gl = document.createElement("canvas").getContext("webgl2");
      const info = gl?.getExtension("WEBGL_debug_renderer_info");
      return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : "unknown";
    });
    warm.push(await timeToMap(page));
    await context.close();

    const moving = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const movingPage = await moving.newPage();
    await timeToMap(movingPage, MORNING);
    firstTrains.push(await timeToMode(movingPage, "Trains"));
    allModes.push(await timeToMode(movingPage, "Buses"));
    if (run === RUNS - 1) await measurePlayback(movingPage);
    await moving.close();

    const slow = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const slowPage = await slow.newPage();
    const session = await slow.newCDPSession(slowPage);
    await session.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 40,
      downloadThroughput: 20e6 / 8,
      uploadThroughput: 5e6 / 8,
    });
    throttled.push(await timeToMap(slowPage));
    await slow.close();
  }
  await measureColors(browser);
  await measurePopulation(browser);
  await measureTown(browser);
  await measureRoads(browser);
  await browser.close();

  console.log("renderer:", renderer);
  console.log("national map complete, cold (ms):", summary(cold));
  console.log("national map complete, warm (ms):", summary(warm));
  console.log("cold at 20 Mbit/s and 40 ms, uncompressed (ms):", summary(throttled));
  console.log("first trains shown (ms):", summary(firstTrains));
  console.log("all timetables ready (ms):", summary(allModes));
  const kb = (bytes) => `${Math.round(bytes / 1000)} kB`;
  for (const name of ["geography", "landscape", "mobility"]) {
    const parts = transfer.filter((item) => item.path.endsWith(`${name}.pmtiles`));
    console.log(`${name} tiles:`, kb(sum(parts)), `in ${parts.length} requests`);
  }
  console.log("requests, first visit:", transfer.length);
  console.log("all map tiles:", kb(sum(transfer.filter((item) => item.path.endsWith(".pmtiles")))));
  for (const file of ["index.json", "catalog.json", "colors.json"]) {
    const body = readFileSync(`dist/data/${file}`);
    console.log(`${file}:`, kb(body.length), "raw,", kb(gzipSync(body).length), "gzip");
  }
  const packed = readdirSync("dist/data").filter((name) =>
    /^(transit|population|walks)/.test(name),
  );
  for (const file of packed) {
    const body = readFileSync(`dist/data/${file}`);
    const unpacked = file.endsWith(".bin") ? gunzipSync(body).length : body.length;
    const sent = file.endsWith(".bin") ? body.length : gzipSync(body).length;
    console.log(`${file}:`, kb(sent), "sent,", kb(unpacked), "unpacked");
  }
  const cars = "dist/data/full";
  for (const file of existsSync(cars) ? readdirSync(cars) : []) {
    console.log(`full/${file}:`, kb(statSync(`${cars}/${file}`).size), "sent");
  }
  const scripts = readdirSync("dist/assets").filter((file) => file.endsWith(".js"));
  for (const file of scripts) {
    const body = readFileSync(`dist/assets/${file}`);
    console.log(`${file}:`, kb(body.length), "raw,", kb(gzipSync(body).length), "gzip");
  }
} finally {
  process.kill(-server.pid);
}

async function waitForServer() {
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      if ((await fetch(base)).ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("vite preview did not start");
}

/** From navigation start until every visible tile and label is drawn. */
async function timeToMap(page, hash = "") {
  await page.goto("about:blank");
  await page.goto(base + hash);
  await page.waitForSelector(".app[data-map=ready]", { polling: "raf" });
  return page.evaluate(() => performance.now());
}

/** From navigation start until the layer panel counts running trips of a mode. */
async function timeToMode(page, label) {
  const row = page.locator(".layer-row", { hasText: label });
  await row.locator(".layer-status", { hasText: "running" }).waitFor({ state: "attached" });
  return page.evaluate(() => performance.now());
}

async function measurePlayback(page) {
  console.log(
    "running at 07:42:",
    await page.locator('fieldset:has(legend:text("Services")) .layer-status').allTextContents(),
  );
  console.log("seek within a day (ms):", await seeks(page, false));
  console.log("seek to another day (ms):", await seeks(page, true));

  const session = await page.context().newCDPSession(page);
  const heap = async () => {
    await session.send("HeapProfiler.collectGarbage");
    const bytes = await page.evaluate(() => performance.memory.usedJSHeapSize);
    return Math.round(bytes / 1e6);
  };
  const before = await heap();
  await seeks(page, true, 120);
  console.log("heap before and after 120 more date changes (MB):", before, await heap());

  await page.goto("about:blank");
  await timeToMap(page, MORNING);
  await timeToMode(page, "Buses");
  await page.getByRole("button", { name: "Play" }).click();
  console.log("frames, national map, 60x:", await frames(page, () => page.waitForTimeout(4000)));
  console.log("frames, national map, 60x, panning:", await frames(page, () => pan(page)));
  await page.goto("about:blank");
  await timeToMap(page, "#map=12.5/47.377/8.53&t=2027-01-13T07:42");
  await timeToMode(page, "Buses");
  await page.getByRole("button", { name: "Play" }).click();
  console.log("frames, Zurich, 60x:", await frames(page, () => page.waitForTimeout(4000)));
  console.log("frames, Zurich, 60x, panning:", await frames(page, () => pan(page)));
}

/** Changing what colours mean, and the signs of lines where the most of them fit. */
async function measureColors(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await timeToMap(page, MORNING);
  await timeToMode(page, "Buses");
  const switches = await page.evaluate(async () => {
    const { Event } = window;
    const select = document.querySelector(".color-by select");
    // React only notices a change that bypasses its own property.
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(select), "value").set;
    const next = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const times = [];
    for (let round = 0; round < 40; round++) {
      const start = performance.now();
      set.call(select, ["mode", "category", "operator", "state", "line"][round % 5]);
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await next();
      await next();
      times.push(performance.now() - start);
      await next();
    }
    return times;
  });
  console.log("change of colours, all modes shown, two frames (ms):", summary(switches));
  await page.goto("about:blank");
  await timeToMap(page, "#map=13.5/47.377/8.53&t=2027-01-13T07:42");
  await timeToMode(page, "Buses");
  await page.getByRole("button", { name: "Play" }).click();
  console.log(
    "frames, Zurich with signs of buses, 60x:",
    await frames(page, () => page.waitForTimeout(4000)),
  );
  console.log(
    "frames, Zurich with signs of buses, 60x, panning:",
    await frames(page, () => pan(page)),
  );
  await context.close();
}

/** The population view: opening it, seeking and playing with the busiest map, and memory. */
async function measurePopulation(browser) {
  const opening = [];
  const inspector = [];
  const switches = [];
  let page;
  for (let run = 0; run < RUNS; run++) {
    await page?.context().close();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    page = await context.newPage();
    await timeToMap(page, MORNING);
    await timeToMode(page, "Buses");
    await page.getByRole("combobox", { name: "Search places" }).fill("Winterthur");
    await page.keyboard.press("Enter");
    await page.getByRole("region", { name: "Selected place" }).waitFor();
    opening.push(
      await page.evaluate(async () => {
        const button = [...document.querySelectorAll("button")].find(
          (item) => item.textContent === "Population",
        );
        const start = performance.now();
        button.click();
        while (!document.querySelector("[data-testid=present-now]")) {
          if (performance.now() - start > 10000) throw new Error("Population did not load");
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        return performance.now() - start;
      }),
    );
    inspector.push(
      await page.evaluate(async () => {
        const start = performance.now();
        document.querySelector(".example").click();
        await new Promise((resolve) => requestAnimationFrame(resolve));
        if (!document.querySelector("[data-testid=person-now]")) throw new Error("No resident");
        return performance.now() - start;
      }),
    );
    await page.getByRole("button", { name: "Close details" }).click();
    switches.push(
      await page.evaluate(async () => {
        const start = performance.now();
        document.querySelector('input[value="change"]').click();
        await new Promise((resolve) => requestAnimationFrame(resolve));
        await new Promise((resolve) => requestAnimationFrame(resolve));
        return performance.now() - start;
      }),
    );
  }
  console.log("population opened, file to first counts (ms):", summary(opening));
  console.log("resident inspector to next frame (ms):", summary(inspector));
  console.log("change of measure, two frames (ms):", summary(switches));
  await timeToMap(page, MORNING + "&population=change");
  await page.getByTestId("model-day").waitFor();

  const session = await page.context().newCDPSession(page);
  const heap = async () => {
    await session.send("HeapProfiler.collectGarbage");
    const bytes = await page.evaluate(() => performance.memory.usedJSHeapSize);
    return Math.round(bytes / 1e6);
  };
  console.log("population, seek within a day (ms):", await seeks(page, false));
  const before = await heap();
  await seeks(page, false, 200);
  for (let round = 0; round < 10; round++) {
    await page.getByRole("button", { name: "Map", exact: true }).click();
    await page.getByRole("button", { name: "Population", exact: true }).click();
  }
  const filter = page.getByRole("combobox", { name: "Purpose" });
  for (const choice of ["work", "education", "leisure", "none", "all"]) {
    await filter.selectOption(choice);
  }
  console.log(
    "heap before and after 200 seeks, 10 openings and 5 filters (MB):",
    before,
    await heap(),
  );

  await page.getByRole("combobox", { name: "Speed" }).selectOption("300");
  await page.getByRole("button", { name: "Play" }).click();
  console.log("frames, population, 300x:", await frames(page, () => page.waitForTimeout(4000)));
  console.log("frames, population, 300x, panning:", await frames(page, () => pan(page)));
  await page.getByRole("checkbox", { name: "Scheduled vehicles" }).check();
  await page.waitForTimeout(500);
  console.log(
    "frames, population and vehicles, 300x:",
    await frames(page, () => page.waitForTimeout(4000)),
  );
  await page.context().close();
}

/** Streets and walkers: what a town costs to load, and to move in. */
async function measureTown(browser) {
  const kb = (bytes) => `${Math.round(bytes / 1000)} kB`;
  for (const [name, view] of [
    ["Baden", "14.5/47.4735/8.3065"],
    ["Zurich", "14.5/47.3750/8.5350"],
    ["Zurich, street level", "17/47.3750/8.5350"],
    ["Zermatt", "14.5/46.0200/7.7480"],
  ]) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const parts = [];
    page.on("requestfinished", async (request) => {
      const { responseBodySize } = await request.sizes();
      if (request.url().endsWith("streets.pmtiles")) parts.push({ size: responseBodySize });
    });
    const time = await timeToMap(page, `#map=${view}&t=2027-01-13T07:42`);
    console.log(
      `${name}: map complete ${Math.round(time)} ms,`,
      `streets ${kb(sum(parts))} in ${parts.length} requests`,
    );
    await context.close();
  }

  const loads = [];
  let page;
  for (let run = 0; run < RUNS; run++) {
    await page?.context().close();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    page = await context.newPage();
    // A busy minute for walkers.
    await timeToMap(page, "#map=13/47.3750/8.5350&t=2027-01-13T16:42");
    loads.push(
      await page.evaluate(async () => {
        const start = performance.now();
        [...document.querySelectorAll("button")]
          .find((item) => item.textContent === "Population")
          .click();
        const shown = () => document.querySelector("[data-testid=walkers-now]")?.textContent;
        while (!shown()?.includes("on a walk now")) {
          if (performance.now() - start > 10000) throw new Error("Walkers did not load");
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        return performance.now() - start;
      }),
    );
  }
  console.log("Zurich, population and walkers opened (ms):", summary(loads));
  console.log(await page.getByTestId("walkers-now").textContent());
  console.log("walkers, seek within a day (ms):", await seeks(page, false));
  await page.getByRole("combobox", { name: "Speed" }).selectOption("60");
  await page.getByRole("button", { name: "Play" }).click();
  console.log("frames, walkers, 60x:", await frames(page, () => page.waitForTimeout(4000)));
  console.log("frames, walkers, 60x, panning:", await frames(page, () => pan(page)));
  await page.getByRole("button", { name: "Pause" }).click();

  const random = page.getByRole("button", { name: "Random walker" }).first();
  const session = await page.context().newCDPSession(page);
  const heap = async () => {
    await session.send("HeapProfiler.collectGarbage");
    const bytes = await page.evaluate(() => performance.memory.usedJSHeapSize);
    return Math.round(bytes / 1e6);
  };
  await random.click();
  await page.getByTestId("walk-now").waitFor();
  const before = await heap();
  for (let press = 0; press < 40; press++) await random.click();
  for (const place of ["Baden", "Winterthur", "Zermatt", "Zürich"]) {
    await page.locator(".walk-places button", { hasText: place }).click();
    await page.waitForTimeout(1500);
  }
  await seeks(page, false, 100);
  console.log(
    "heap before and after 40 walkers, 4 places and 100 seeks (MB):",
    before,
    await heap(),
  );
  await page.context().close();
}

/** Simulated cars: opening their view, moving in it, and memory after going around the clock. */
async function measureRoads(browser) {
  const kb = (bytes) => `${Math.round(bytes / 1000)} kB`;
  const loads = [];
  let page;
  let parts;
  for (let run = 0; run < RUNS; run++) {
    await page?.context().close();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    page = await context.newPage();
    parts = [];
    page.on("requestfinished", async (request) => {
      const { responseBodySize } = await request.sizes();
      const path = new URL(request.url()).pathname;
      const kind = path.includes("/full/")
        ? "cars"
        : path.includes("population")
          ? "population"
          : null;
      if (kind) parts.push({ kind, size: responseBodySize });
    });
    // The busiest quarter of an hour, with the whole region in view.
    await timeToMap(page, "#map=10.6/47.42/8.2&t=2027-01-13T17:30");
    loads.push(
      await page.evaluate(async () => {
        const start = performance.now();
        [...document.querySelectorAll("button")]
          .find((item) => item.textContent === "Roads")
          .click();
        const shown = () => document.querySelector("[data-testid=cars-now]")?.textContent;
        while (!shown() || shown().includes("Loading")) {
          if (performance.now() - start > 30000) throw new Error("Cars did not load");
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        return performance.now() - start;
      }),
    );
  }
  await page.waitForTimeout(1500);
  console.log("roads opened, files to first counts (ms):", summary(loads));
  for (const wanted of ["population", "cars"]) {
    const own = parts.filter(({ kind }) => kind === wanted);
    console.log(`${wanted} files for that:`, kb(sum(own)), `in ${own.length} requests`);
  }
  console.log(await page.getByTestId("cars-now").innerText());
  await seeks(page, false, 60);
  await page.waitForTimeout(500);
  console.log("cars, seek within a day, everything loaded (ms):", await seeks(page, false, 100));
  const session = await page.context().newCDPSession(page);
  const heap = async () => {
    await session.send("HeapProfiler.collectGarbage");
    const bytes = await page.evaluate(() => performance.memory.usedJSHeapSize);
    return Math.round(bytes / 1e6);
  };
  const before = await heap();
  await seeks(page, false, 300);
  console.log("heap before and after 300 seeks (MB):", before, await heap());

  for (const [name, view] of [
    ["country", "7.6/46.8/8.2"],
    ["region", "10.6/47.42/8.2"],
    ["town", "13.6/47.473/8.305"],
  ]) {
    await page.goto("about:blank");
    await timeToMap(page, `#map=${view}&t=2027-01-13T17:00&roads=jams`);
    await page.getByTestId("cars-now").waitFor();
    await page.getByRole("combobox", { name: "Speed" }).selectOption("60");
    await page.getByRole("button", { name: "Play" }).click();
    console.log(`frames, cars, ${name}, 60x:`, await frames(page, () => page.waitForTimeout(4000)));
    console.log(`frames, cars, ${name}, 60x, panning:`, await frames(page, () => pan(page)));
  }
  await page.getByRole("button", { name: "Follow a driver" }).click();
  await page.waitForTimeout(1200);
  console.log("frames, following a car, 60x:", await frames(page, () => page.waitForTimeout(3000)));
  await page.context().close();
}

/** From the change of the control until the frame that shows the new moment. */
async function seeks(page, changeDate, count = 40) {
  const times = await page.evaluate(
    async ([changeDate, count]) => {
      const set = (input, value) => {
        const { set } = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value");
        set.call(input, value);
        input.dispatchEvent(new window.Event("input", { bubbles: true }));
        input.dispatchEvent(new window.Event("change", { bubbles: true }));
      };
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const result = [];
      for (let step = 0; step < count; step++) {
        await frame();
        const start = performance.now();
        if (changeDate) {
          const date = new Date(Date.UTC(2027, 1, 1 + step)).toISOString().slice(0, 10);
          set(document.querySelector(".playback input[type=date]"), date);
        } else {
          const second = (((step * 7919) % 1080) + 360) * 60_000;
          set(document.querySelector(".playback input[type=range]"), String(second));
        }
        // The new moment is evaluated in the next frame and visible when the one after begins.
        await frame();
        await frame();
        result.push(performance.now() - start);
      }
      return result;
    },
    [changeDate, count],
  );
  times.sort((a, b) => a - b);
  const at = (share) => Math.round(times[Math.floor(times.length * share)]);
  return { median: at(0.5), p95: at(0.95) };
}

async function pan(page) {
  await page.mouse.move(900, 350);
  await page.mouse.down();
  for (let step = 0; step < 90; step++) {
    await page.mouse.move(900 - step * 4, 350 + Math.sin(step / 8) * 60);
  }
  await page.mouse.up();
}

async function frames(page, during) {
  await page.evaluate(() => {
    window.frames_ = [];
    let last = performance.now();
    const tick = (now) => {
      window.frames_.push(now - last);
      last = now;
      window.request_ = requestAnimationFrame(tick);
    };
    window.request_ = requestAnimationFrame(tick);
  });
  await during();
  const all = await page.evaluate(() => {
    window.cancelAnimationFrame(window.request_);
    return window.frames_;
  });
  const sorted = all.slice(1).sort((a, b) => a - b);
  const at = (share) => `${sorted[Math.floor(sorted.length * share)].toFixed(1)} ms`;
  return { count: sorted.length, median: at(0.5), p95: at(0.95), longest: at(0.999) };
}

function sum(items) {
  return items.reduce((total, item) => total + item.size, 0);
}

function summary(values) {
  const sorted = values.map(Math.round).sort((a, b) => a - b);
  return { median: sorted[Math.floor(sorted.length / 2)], min: sorted[0], max: sorted.at(-1) };
}
