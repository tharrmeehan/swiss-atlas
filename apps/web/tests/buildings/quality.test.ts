import { describe, expect, it } from "vitest";
import {
  closeEnough,
  eased,
  Governor,
  PRESETS,
  QUALITIES,
} from "../../src/features/buildings/quality";

describe("when buildings are worth loading", () => {
  it.each(QUALITIES)("does not flicker at the edge: %s", (quality) => {
    const preset = PRESETS[quality];
    const between = (preset.enter + preset.leave) / 2;
    expect(closeEnough(between, false, preset)).toBe(false);
    expect(closeEnough(preset.enter, false, preset)).toBe(true);
    expect(closeEnough(between, true, preset)).toBe(true);
    expect(closeEnough(preset.leave - 0.01, true, preset)).toBe(false);
  });

  it("shows more with every step of quality", () => {
    const [low, middle, high] = QUALITIES.map((quality) => PRESETS[quality]);
    for (const [less, more] of [
      [low, middle],
      [middle, high],
    ] as const) {
      expect(more!.limits.triangles).toBeGreaterThan(less!.limits.triangles);
      expect(more!.reach).toBeGreaterThan(less!.reach);
      expect(more!.enter).toBeLessThan(less!.enter);
    }
  });
});

describe("under strain", () => {
  const run = (governor: Governor, frames: number, milliseconds: number, from: number) => {
    let now = from;
    let changes = 0;
    for (let frame = 0; frame < frames; frame++) {
      now += milliseconds;
      if (governor.frame(now)) changes++;
    }
    return { now, changes };
  };

  it("draws less after a second or two of slow frames, and no less than half", () => {
    const governor = new Governor();
    const { changes } = run(governor, 500, 60, 0);
    expect(governor.strain).toBe(2);
    expect(changes).toBe(2);
    const preset = eased(PRESETS.balanced, 2);
    expect(preset.limits.triangles).toBe(PRESETS.balanced.limits.triangles / 2);
    expect(preset.enter).toBe(PRESETS.balanced.enter);
  });

  it("does not mind a hiccup or a pause", () => {
    const governor = new Governor();
    let { now } = run(governor, 30, 16, 0);
    governor.frame((now += 200));
    ({ now } = run(governor, 30, 16, now));
    // The map stood still for a minute.
    governor.frame((now += 60_000));
    run(governor, 60, 16, now);
    expect(governor.strain).toBe(0);
  });

  it("recovers slowly, one step at a time", () => {
    const governor = new Governor();
    const { now } = run(governor, 100, 60, 0);
    expect(governor.strain).toBe(2);
    const calm = run(governor, 200, 16, now);
    expect(governor.strain).toBe(2);
    run(governor, 120, 16, calm.now);
    expect(governor.strain).toBe(1);
  });
});
