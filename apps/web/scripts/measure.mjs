/**
 * Measures the production build in headless Chromium: transfer sizes, time to a complete national
 * map, and frame times while panning. Run `pnpm build` first, then `pnpm measure`.
 *
 * `vite preview` does not compress, so script sizes are over-the-wire upper bounds; the gzip sizes
 * a normal host would send are reported separately.
 */
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { chromium } from "@playwright/test";

const PORT = 4175;
const RUNS = 5;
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
    args: ["--enable-gpu", "--use-angle=default", "--enable-unsafe-swiftshader"],
  });
  const cold = [];
  const warm = [];
  const throttled = [];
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
    if (run === RUNS - 1) console.log("frames while panning:", await panFrames(page));
    await context.close();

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
async function timeToMap(page) {
  await page.goto("about:blank");
  await page.goto(base);
  await page.waitForSelector(".app[data-map=ready]", { polling: "raf" });
  return page.evaluate(() => performance.now());
}

async function panFrames(page) {
  await page.evaluate(() => {
    window.frames_ = [];
    let last = performance.now();
    const tick = (now) => {
      window.frames_.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.mouse.move(900, 450);
  await page.mouse.down();
  for (let step = 0; step < 90; step++) {
    await page.mouse.move(900 - step * 4, 450 + Math.sin(step / 8) * 60);
  }
  await page.mouse.up();
  const frames = (await page.evaluate(() => window.frames_)).slice(1).sort((a, b) => a - b);
  const at = (share) => `${frames[Math.floor(frames.length * share)].toFixed(1)} ms`;
  return { count: frames.length, median: at(0.5), p95: at(0.95), longest: at(0.999) };
}

function sum(items) {
  return items.reduce((total, item) => total + item.size, 0);
}

function summary(values) {
  const sorted = values.map(Math.round).sort((a, b) => a - b);
  return { median: sorted[Math.floor(sorted.length / 2)], min: sorted[0], max: sorted.at(-1) };
}
