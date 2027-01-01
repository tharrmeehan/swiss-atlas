/**
 * What 3D buildings cost: frame times while panning a dense city during playback, time to the first
 * roof, transfer, memory of the page and the graphics card, and whether switching leaves anything
 * behind. Run `pnpm build` first.
 *
 * The first run asks swisstopo for the tiles of the measured places and keeps them in
 * `test-results/buildings`. Later runs replay them, so that repeated measurements do not load a public
 * service. `--live` measures the first roof over the network. `--base=URL` measures another build, for
 * example an older release, with the layer off.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { chromium } from "@playwright/test";

const argument = (name) =>
  process.argv.find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3);
const LIVE = process.argv.includes("--live");
const PORT = 4176;
const base = argument("base") ?? `http://localhost:${PORT}/`;
const RUNS = Number(argument("runs") ?? 3);
const SECONDS = Number(argument("seconds") ?? 30);
const RATIO = Number(argument("ratio") ?? 1);
const CACHE = "test-results/buildings";
const LAYERS =
  "trains,trams,buses,ferries,cableways,cantons,municipalities,names,rail,tram,stations,roads,paths,water,landcover";
const MORNING = "t=2027-01-13T07:42";
const ZURICH = "map=15.60/47.3765/8.5380/0/50";

const server = argument("base")
  ? null
  : spawn(
      "pnpm",
      ["exec", "vite", "preview", "--port", String(PORT), "--strictPort", "--bypass-lock"],
      { stdio: "ignore", detached: true },
    );
try {
  await waitForServer();
  const browser = await chromium.launch({
    args: [
      "--enable-gpu",
      "--use-angle=default",
      "--enable-unsafe-swiftshader",
      "--enable-precise-memory-info",
    ],
  });
  if (argument("base")) {
    for (let run = 0; run < RUNS; run++) console.log("off:", await pan(browser, null));
  } else {
    sizes();
    await silence(browser);
    await firstRoof(browser);
    for (const quality of [null, "performance", "balanced", "high"]) {
      for (let run = 0; run < RUNS; run++) {
        console.log(`${quality ?? "off"}:`, await pan(browser, quality));
      }
    }
    await toggles(browser);
    await travel(browser);
  }
  await browser.close();
} finally {
  if (server) process.kill(-server.pid);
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

/** What a visitor loads at the start, and what only buildings need. */
function sizes() {
  for (const file of readdirSync("dist/assets")) {
    if (!/^(index|runtime|worker|draco).*\.(js|wasm)$/.test(file)) continue;
    const body = readFileSync(`dist/assets/${file}`);
    console.log(`${file}:`, body.length, "bytes,", gzipSync(body).length, "gzip");
  }
}

async function open(browser, hash, { live = false } = {}) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: RATIO,
  });
  const page = await context.newPage();
  const federal = { requests: 0, bytes: 0 };
  page.on("pageerror", (error) => {
    console.log("page error:", error.message);
  });
  page.on("requestfinished", async (request) => {
    if (!request.url().startsWith("https://3d.geo.admin.ch/")) return;
    federal.requests++;
    federal.bytes += (await request.sizes()).responseBodySize;
  });
  await page.addInitScript(watchGraphics);
  if (!live) await page.route("https://3d.geo.admin.ch/**", replay);
  await page.goto(`${base}#${hash}`);
  await page.waitForSelector(".app[data-map=ready]");
  return { context, page, federal };
}

async function replay(route) {
  const url = route.request().url();
  const file = `${CACHE}/${createHash("sha256").update(url).digest("hex").slice(0, 32)}`;
  if (!existsSync(file)) {
    mkdirSync(CACHE, { recursive: true });
    const response = await route.fetch();
    if (!response.ok()) {
      await route.fulfill({ response });
      return;
    }
    writeFileSync(file, await response.body());
  }
  await route
    .fulfill({ body: readFileSync(file), headers: { "access-control-allow-origin": "*" } })
    // The page no longer waits for it.
    .catch(() => undefined);
}

/** Counts what lives on the graphics card. An estimate: drivers add their own. */
function watchGraphics() {
  const live = { bytes: 0, objects: 0 };
  window.graphics_ = live;
  const sizes = new Map();
  const bound = new Map();
  const { prototype } = window.WebGL2RenderingContext;
  const wrap = (name, before) => {
    const original = prototype[name];
    prototype[name] = function (...values) {
      const result = original.apply(this, values);
      before(values, result);
      return result;
    };
  };
  const set = (object, bytes) => {
    if (!object) return;
    live.bytes += bytes - (sizes.get(object) ?? 0);
    sizes.set(object, bytes);
  };
  for (const kind of ["Buffer", "Texture", "Renderbuffer", "Framebuffer", "VertexArray"]) {
    wrap(`create${kind}`, (_, object) => {
      live.objects++;
      sizes.set(object, 0);
    });
    wrap(`delete${kind}`, ([object]) => {
      if (!sizes.has(object)) return;
      live.objects--;
      set(object, 0);
      sizes.delete(object);
    });
    if (kind !== "Framebuffer" && kind !== "VertexArray") {
      wrap(`bind${kind}`, ([target, object]) => bound.set(target, object));
    }
  }
  wrap("bufferData", ([target, data]) =>
    set(bound.get(target), typeof data === "number" ? data : (data?.byteLength ?? 0)),
  );
  wrap("texStorage2D", ([target, , , width, height]) => set(bound.get(target), width * height * 4));
  wrap("renderbufferStorageMultisample", ([target, samples, , width, height]) =>
    set(bound.get(target), width * height * 4 * samples),
  );
}

function hashOf(view, quality) {
  return `${view}&${MORNING}&layers=${LAYERS}${quality ? `,buildings&quality=${quality}` : ""}`;
}

async function shown(page) {
  await page.waitForSelector(".app[data-buildings=visible]", { timeout: 60_000 });
}

/** Until nothing has arrived for a second. */
async function settled(federal) {
  for (let last = -1; last !== federal.requests;) {
    last = federal.requests;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

async function silence(browser) {
  const { context, page, federal } = await open(browser, `map=7.5/46.8/8.2&${MORNING}`);
  await page.waitForTimeout(2000);
  const code = () =>
    page.evaluate(
      () =>
        performance.getEntriesByType("resource").filter(({ name }) => /runtime|draco/.test(name))
          .length,
    );
  console.log("layer off: requests", federal.requests, "files of the renderer", await code());
  await page.getByRole("checkbox", { name: "3D buildings" }).check();
  await page.waitForTimeout(2000);
  console.log("on, whole country: requests", federal.requests, "files", await code());
  await context.close();
}

async function firstRoof(browser) {
  for (const [name, view] of [
    ["Baden", "map=15.60/47.4755/8.3075/0/50"],
    ["Zurich", ZURICH],
    ["Zermatt", "map=15.60/46.0207/7.7480/0/50"],
  ]) {
    const times = [];
    let federal;
    for (let run = 0; run < RUNS; run++) {
      const opened = await open(browser, `${view}&${MORNING}`, { live: LIVE });
      federal = opened.federal;
      times.push(
        await opened.page.evaluate(async () => {
          const start = performance.now();
          [...document.querySelectorAll(".layer-row")]
            .find((row) => row.textContent.includes("3D buildings"))
            .querySelector("input")
            .click();
          while (document.querySelector(".app").dataset.buildings !== "visible") {
            await new Promise((resolve) => requestAnimationFrame(resolve));
          }
          return performance.now() - start;
        }),
      );
      await settled(federal);
      await opened.context.close();
    }
    console.log(
      `first roof, ${name}, ${LIVE ? "live, cold cache" : "replayed"} (ms):`,
      summary(times),
      `then ${federal.requests} files, ${(federal.bytes / 1e6).toFixed(1)} MB`,
    );
  }
}

async function pan(browser, quality) {
  const { context, page, federal } = await open(browser, hashOf(ZURICH, quality));
  await page.locator(".layer-row", { hasText: "Buses" }).getByText("running").waitFor();
  if (quality) await shown(page);
  await settled(federal);
  await page.getByRole("button", { name: "Play" }).click();
  await page.evaluate(() => {
    window.frames_ = [];
    window.tasks_ = [];
    new window.PerformanceObserver((list) => {
      window.tasks_.push(...list.getEntries().map(({ duration }) => duration));
    }).observe({ type: "longtask" });
    let last = performance.now();
    const tick = (now) => {
      window.frames_.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const end = Date.now() + SECONDS * 1000;
  for (let leg = 0; Date.now() < end; leg++) {
    // Around a block, so that new tiles keep coming and the way ends where it began.
    const [dx, dy] = [
      [-4, 0],
      [0, 3],
      [4, 0],
      [0, -3],
    ][leg % 4];
    const [x, y] = [850 - dx * 45, 360 - dy * 45];
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let step = 1; step <= 90; step++) await page.mouse.move(x + dx * step, y + dy * step);
    await page.mouse.up();
  }
  const result = await page.evaluate(() => ({
    frames: window.frames_.slice(1),
    tasks: window.tasks_,
    graphics: window.graphics_.bytes,
    heap: performance.memory.usedJSHeapSize,
  }));
  await context.close();
  const sorted = result.frames.sort((a, b) => a - b);
  const at = (share) => Number(sorted[Math.floor(sorted.length * share)].toFixed(1));
  return {
    frames: sorted.length,
    p50: at(0.5),
    p95: at(0.95),
    p99: at(0.99),
    longTasks: result.tasks.length,
    longest: Math.round(Math.max(0, ...result.tasks)),
    graphicsMB: Math.round(result.graphics / 1e6),
    heapMB: Math.round(result.heap / 1e6),
    federal: federal.requests,
  };
}

async function memory(page) {
  const session = await page.context().newCDPSession(page);
  await session.send("HeapProfiler.collectGarbage");
  await session.detach();
  return page.evaluate(() => ({
    heapMB: Math.round(performance.memory.usedJSHeapSize / 1e6),
    graphicsMB: Math.round(window.graphics_.bytes / 1e6),
    graphicsObjects: window.graphics_.objects,
  }));
}

/** On and off ten times. Afterwards everything is as before. */
async function toggles(browser) {
  const { context, page, federal } = await open(browser, hashOf(ZURICH, null));
  const box = page.getByRole("checkbox", { name: "3D buildings" });
  await page.waitForTimeout(2000);
  console.log("before any building:", await memory(page), "workers", page.workers().length);
  for (let round = 1; round <= 10; round++) {
    await box.check();
    await shown(page);
    await settled(federal);
    if (round === 1 || round === 10) {
      console.log(`round ${round}, on:`, await memory(page), "workers", page.workers().length);
    }
    await box.uncheck();
    await page.waitForTimeout(300);
    if (round === 1 || round === 10) {
      console.log(`round ${round}, off:`, await memory(page), "workers", page.workers().length);
    }
  }
  await context.close();
}

/** From city to city and back, three times. */
async function travel(browser) {
  const { context, page, federal } = await open(browser, hashOf(ZURICH, "balanced"));
  const search = async (text) => {
    const input = page.getByRole("combobox", { name: "Search places" });
    await input.fill(text);
    await input.press("Enter");
    await page.waitForTimeout(2500);
    while ((await page.locator(".app").getAttribute("data-buildings")) === "waiting-for-zoom") {
      await page.getByRole("button", { name: "Zoom in" }).click();
      await page.waitForTimeout(700);
    }
    await shown(page);
    await settled(federal);
  };
  for (let round = 1; round <= 3; round++) {
    for (const place of ["Basel SBB", "Bern", "Lausanne", "Baden"]) await search(place);
    console.log(`after ${round} rounds through 4 cities:`, await memory(page));
  }
  await page.getByRole("button", { name: "Show all of Switzerland" }).click();
  await page.waitForTimeout(3000);
  const before = federal.requests;
  await page.waitForTimeout(3000);
  console.log(
    "whole country again:",
    await memory(page),
    "new requests",
    federal.requests - before,
  );
  await context.close();
}

function summary(values) {
  const sorted = values.map(Math.round).sort((a, b) => a - b);
  return { median: sorted[Math.floor(sorted.length / 2)], min: sorted[0], max: sorted.at(-1) };
}
