import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";

/** The simulated cars are not in Git, so a fresh copy and the hosted checks do not have them. */
export const hasCars = existsSync(join(import.meta.dirname, "../dist/data/full/full.json"));

export async function openAtlas(page: Page, hash = ""): Promise<void> {
  await page.goto(`/${hash}`);
  await expect(page.locator(".app[data-map=ready]")).toBeVisible();
}

/** Camera as written to the link after the map stops moving. */
export function zoomInUrl(page: Page): number {
  const match = /map=([\d.]+)/.exec(page.url());
  return Number(match?.[1] ?? NaN);
}

export async function search(page: Page, text: string): Promise<void> {
  const input = page.getByRole("combobox", { name: "Search places" });
  await input.fill(text);
  await input.press("Enter");
}

export const inspector = (page: Page) => page.getByRole("region", { name: "Selected place" });

/** Offsets around a point, nearest first. */
export function grid(reach: number, step: number): [number, number][] {
  const offsets: [number, number][] = [];
  for (let dx = -reach; dx <= reach; dx += step) {
    for (let dy = -reach; dy <= reach; dy += step) offsets.push([dx, dy]);
  }
  return offsets.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
}

export const service = (page: Page) => page.getByRole("region", { name: "Selected service" });
export const clock = (page: Page) => page.getByTestId("playback-time");

/** Wait until every timetable has arrived. */
export async function openPlayback(page: Page, hash = ""): Promise<void> {
  await openAtlas(page, hash);
  // The row is there but hidden while the layer panel of a phone is closed.
  await expect(page.locator(".layer-row", { hasText: "Buses" })).toContainText("running");
}

/** Pick a known scheduled vehicle at an offset from the centre of the test view. */
export async function selectVehicle(page: Page, dx: number, dy: number): Promise<void> {
  const canvas = page.locator(".maplibregl-canvas");
  const bounds = await canvas.boundingBox();
  if (!bounds) throw new Error("Map canvas is not visible");
  await canvas.click({ position: { x: bounds.width / 2 + dx, y: bounds.height / 2 + dy } });
  await expect(service(page)).toBeVisible();
}
