import { expect, type Page } from "@playwright/test";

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
