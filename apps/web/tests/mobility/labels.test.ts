import { describe, expect, it } from "vitest";
import {
  labelClasses,
  labelOrder,
  LabelQueue,
  SELECTED_ORDER,
} from "../../src/features/mobility/rendering/labels";

const route = (name: string, category: string) => ({
  id: name,
  name,
  category,
  type: 0,
  agency: 0,
  onRequest: false,
});
const settle = (queue: LabelQueue, gap = 0) => {
  const placed: number[] = [];
  queue.settle(400, 400, gap, (item) => placed.push(item));
  return placed;
};

describe("signs of lines", () => {
  const [long, suburban, bus, unnamed] = labelClasses([
    route("IC1", "IC"),
    route("S9", "S"),
    route("4", "B"),
    route("", "B"),
  ]) as unknown as [number, number, number, number];

  it("appear by class as the map comes closer", () => {
    const visible = (zoom: number) =>
      [long, suburban, bus, unnamed].map((service) => labelOrder(service, zoom, false) >= 0);
    expect(visible(7.5)).toEqual([true, false, false, false]);
    expect(visible(10)).toEqual([true, true, false, false]);
    expect(visible(14)).toEqual([true, true, true, false]);
  });

  it("go to the more important service, whatever comes first", () => {
    const queue = new LabelQueue();
    queue.add(labelOrder(bus, 14, false), 1, 100, 100, 40, 16);
    queue.add(labelOrder(long, 14, false), 2, 110, 100, 40, 16);
    queue.add(labelOrder(bus, 14, false), 3, 300, 100, 40, 16);
    expect(settle(queue)).toEqual([2, 3]);
  });

  it("stay with the vehicle that had one", () => {
    const queue = new LabelQueue();
    queue.add(labelOrder(bus, 14, false), 1, 100, 100, 40, 16);
    queue.add(labelOrder(bus, 14, true), 2, 110, 100, 40, 16);
    expect(settle(queue)).toEqual([2]);
  });

  it("always name the selected vehicle", () => {
    const queue = new LabelQueue();
    queue.add(labelOrder(long, 14, true), 1, 100, 100, 40, 16);
    queue.add(SELECTED_ORDER, 2, 110, 100, 40, 16);
    expect(settle(queue)).toEqual([2]);
  });

  it("keep the distance they are asked for, and forget the frame before", () => {
    const queue = new LabelQueue();
    const fill = () => {
      queue.clear();
      queue.add(1, 1, 100, 100, 40, 16);
      queue.add(1, 2, 160, 100, 40, 16);
    };
    fill();
    expect(settle(queue, 0)).toEqual([1, 2]);
    fill();
    expect(settle(queue, 24)).toEqual([1]);
    fill();
    expect(settle(queue, 0)).toEqual([1, 2]);
  });

  it("cope with more vehicles than there was room for", () => {
    const queue = new LabelQueue();
    for (let item = 0; item < 1000; item++) {
      queue.add(1, item, (item % 10) * 40, Math.floor(item / 10) * 4, 30, 16);
    }
    expect(queue.size).toBe(1000);
    const placed = settle(queue);
    expect(placed.length).toBeGreaterThan(50);
    expect(placed.length).toBeLessThan(200);
  });
});
