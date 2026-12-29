/** Which vehicles get a sign with their line, and where. No graphics here. */
import type { TransitMode } from "../../../domain/contracts";
import { serviceGroup, type ServiceGroup } from "../categories";
import type { Route } from "../data/timetable";

/** First zoom level that shows the signs of a class of service. Lower classes win the space. */
const FROM_ZOOM = [7, 8.5, 9.5, 12.25, 13.25] as const;
const CLASS: Record<ServiceGroup, number> = {
  intercity: 0,
  interregio: 1,
  regioexpress: 1,
  suburban: 2,
  regional: 2,
  other: 2,
  tram: 3,
  boat: 3,
  cableway: 3,
  bus: 4,
  nightbus: 4,
  replacement: 4,
};
/** Order of a vehicle that is always named. */
export const SELECTED_ORDER = 0;
const ORDERS = 1 + 2 * FROM_ZOOM.length;

/** Class of service by route, or -1 for routes without a published label. */
export function labelClasses(routes: readonly Route[]): Int8Array {
  return Int8Array.from(routes, ({ name, category }) =>
    name === "" ? -1 : CLASS[serviceGroup(category)],
  );
}

/** Place in the queue, or -1 when the zoom level is too low for this class. */
export function labelOrder(service: number, zoom: number, shownBefore: boolean): number {
  if (service < 0 || zoom < FROM_ZOOM[service]!) return -1;
  // Signs that are there stay, so that they do not flicker when vehicles pass each other.
  return 1 + service * 2 + (shownBefore ? 0 : 1);
}

export type LabelVehicle = { mode: TransitMode; trip: number; day: number };

const CELL = 8;
const ROOM = 256;

/**
 * Signs that compete for space on the screen. Reused between frames, so that a busy town does not
 * leave thousands of small objects behind every time.
 */
export class LabelQueue {
  #count = 0;
  /** Left, top, width and height in pixels. */
  #boxes = new Float32Array(ROOM * 4);
  #order = new Uint8Array(ROOM);
  #item = new Uint32Array(ROOM);
  #taken = new Uint8Array(0);

  clear(): void {
    this.#count = 0;
  }

  get size(): number {
    return this.#count;
  }

  /** `item` is a number of the caller, given back by `settle`. */
  add(order: number, item: number, left: number, top: number, width: number, height: number): void {
    if (this.#count === this.#order.length) this.#grow();
    const row = this.#count++;
    this.#order[row] = order;
    this.#item[row] = item;
    this.#boxes[row * 4] = left;
    this.#boxes[row * 4 + 1] = top;
    this.#boxes[row * 4 + 2] = width;
    this.#boxes[row * 4 + 3] = height;
  }

  /** Calls back for every sign that finds a free place, the most important ones first. */
  settle(
    screenWidth: number,
    screenHeight: number,
    gap: number,
    place: (item: number, left: number, top: number) => void,
  ): void {
    const columns = Math.ceil(screenWidth / CELL);
    const rows = Math.ceil(screenHeight / CELL);
    if (this.#taken.length < columns * rows) this.#taken = new Uint8Array(columns * rows);
    else this.#taken.fill(0);
    for (let order = 0; order < ORDERS; order++) {
      for (let row = 0; row < this.#count; row++) {
        if (this.#order[row] !== order) continue;
        const left = this.#boxes[row * 4]!;
        const top = this.#boxes[row * 4 + 1]!;
        const width = this.#boxes[row * 4 + 2]!;
        const height = this.#boxes[row * 4 + 3]!;
        const from = Math.max(0, Math.floor((left - gap) / CELL));
        const to = Math.min(columns - 1, Math.floor((left + width + gap) / CELL));
        const above = Math.max(0, Math.floor((top - gap) / CELL));
        const below = Math.min(rows - 1, Math.floor((top + height + gap) / CELL));
        if (from > to || above > below) continue;
        if (order !== SELECTED_ORDER && !this.#free(columns, from, to, above, below)) continue;
        for (let y = above; y <= below; y++) {
          this.#taken.fill(1, y * columns + from, y * columns + to + 1);
        }
        place(this.#item[row]!, left, top);
      }
    }
  }

  #free(columns: number, from: number, to: number, above: number, below: number): boolean {
    for (let y = above; y <= below; y++) {
      for (let x = from; x <= to; x++) if (this.#taken[y * columns + x] === 1) return false;
    }
    return true;
  }

  #grow(): void {
    const [boxes, order, item] = [this.#boxes, this.#order, this.#item];
    this.#boxes = new Float32Array(boxes.length * 2);
    this.#boxes.set(boxes);
    this.#order = new Uint8Array(order.length * 2);
    this.#order.set(order);
    this.#item = new Uint32Array(item.length * 2);
    this.#item.set(item);
  }
}
