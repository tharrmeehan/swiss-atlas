/**
 * Measures the production build in headless Chromium: transfer sizes, time to a complete national
 * map and to the first vehicles, frame times, seeking and memory. Run `pnpm build` first, then
 * `pnpm measure`.
 *
 * `vite preview` does not compress, so script sizes are over-the-wire upper bounds; the gzip sizes
 * a normal host would send are reported separately.
 */
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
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
  for (const file of ["index.json", "catalog.json"]) {
    const body = readFileSync(`dist/data/${file}`);
    console.log(`${file}:`, kb(body.length), "raw,", kb(gzipSync(body).length), "gzip");
  }
  for (const file of readdirSync("dist/data").filter((name) => name.startsWith("transit"))) {
    const body = readFileSync(`dist/data/${file}`);
    const unpacked = file.endsWith(".bin") ? gunzipSync(body).length : body.length;
    const sent = file.endsWith(".bin") ? body.length : gzipSync(body).length;
    console.log(`${file}:`, kb(sent), "sent,", kb(unpacked), "unpacked");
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
