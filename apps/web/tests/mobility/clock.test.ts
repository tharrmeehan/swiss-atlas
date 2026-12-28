import { describe, expect, it } from "vitest";
import { PlaybackClock } from "../../src/features/mobility/engine/clock";

const START = 1_000_000;
const END = 2_000_000;

describe("playback clock", () => {
  it("runs at the chosen speed and freezes when paused", () => {
    const clock = new PlaybackClock(START, END, START);
    clock.setSpeed(60, 0);
    clock.play(100);
    expect(clock.tick(600)).toBe(START + 30_000);
    clock.pause(700);
    expect(clock.tick(5000)).toBe(START + 36_000);
  });

  it("does not depend on the number of frames", () => {
    const run = (frames: number) => {
      const clock = new PlaybackClock(START, END, START);
      clock.setSpeed(30, 0);
      clock.play(0);
      for (let frame = 1; frame <= frames; frame++) clock.tick((900 * frame) / frames);
      return clock.at(900);
    };
    expect(run(1)).toBe(START + 27_000);
    expect(run(7)).toBe(run(1));
    expect(run(540)).toBe(run(1));
  });

  it("keeps the instant when the speed changes", () => {
    const clock = new PlaybackClock(START, END, START);
    clock.setSpeed(10, 0);
    clock.play(0);
    clock.setSpeed(300, 500);
    expect(clock.at(500)).toBe(START + 5000);
    expect(clock.at(600)).toBe(START + 35_000);
  });

  it("seeks exactly in both directions, playing or paused", () => {
    const clock = new PlaybackClock(START, END, START);
    clock.seek(START + 500_000, 0);
    expect(clock.at(99)).toBe(START + 500_000);
    clock.play(100);
    clock.seek(START + 20, 200);
    expect(clock.playing).toBe(true);
    expect(clock.at(201)).toBe(START + 21);
  });

  it("continues where it was after a frame that came far too late", () => {
    const clock = new PlaybackClock(START, END, START);
    clock.setSpeed(60, 0);
    clock.play(0);
    clock.tick(500);
    expect(clock.tick(3_600_500)).toBe(START + 30_000);
    expect(clock.tick(3_600_600)).toBe(START + 36_000);
  });

  it("stays inside the timetable and stops at its end", () => {
    const clock = new PlaybackClock(START, END, START - 5);
    expect(clock.at(0)).toBe(START);
    clock.seek(END - 100, 0);
    clock.play(0);
    expect(clock.tick(500)).toBe(END - 1);
    expect(clock.playing).toBe(false);
    clock.play(600);
    expect(clock.playing).toBe(false);
    clock.seek(END + 5, 700);
    expect(clock.at(700)).toBe(END - 1);
  });
});
