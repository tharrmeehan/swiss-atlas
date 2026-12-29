import { describe, expect, it } from "vitest";
import { palettes } from "../../src/features/map/palette";
import { SERVICE_GROUPS, serviceGroup } from "../../src/features/mobility/categories";
import { COLOR_MODES, contrast, Encoding, packed } from "../../src/features/mobility/encoding";
import { LINE, parseFeed, STOPS } from "./feed";
import { color, line, registry } from "./registry";

const themes = ["light", "dark"] as const;
const route = (id: string, category = "S") => ({ id, category });

describe("published colours", () => {
  const lines = registry([
    line("blue", { color: color() }),
    line("orange", { color: color({ background: "#f39200", text: "#ffffff" }) }),
    line("black", { color: color({ background: "#000000", text: "#fff200" }) }),
    line("white", { color: color({ background: "#ffffff", text: "#000000", border: "#86c2eb" }) }),
    line("bare", { color: { ...color({ background: "#ee1490" }), text: undefined } }),
    line("none"),
  ]);

  it.each(themes)("stay exactly as published in the %s theme", (theme) => {
    const encoding = new Encoding("line", lines, theme);
    for (const id of ["blue", "orange", "black", "white", "bare"]) {
      const paint = encoding.paint(route(id), "rail");
      expect(paint.fill).toBe(lines.line(id)?.color?.background);
      expect(paint.published).toBe(lines.line(id)?.color);
      expect(paint.missing).toBe(false);
    }
    expect(encoding.paint(route("black"), "rail").text).toBe("#fff200");
    expect(encoding.paint(route("white"), "rail").border).toBe("#86c2eb");
  });

  it("get another text colour only where the published one is missing or hard to read", () => {
    const encoding = new Encoding("line", lines, "light");
    const orange = encoding.paint(route("orange"), "rail");
    expect(orange.text).toBe("#000000");
    expect(orange.published?.text).toBe("#ffffff");
    for (const id of ["blue", "orange", "black", "white", "bare"]) {
      const { fill, text } = encoding.paint(route(id), "rail");
      expect(contrast(fill, text)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("are never invented", () => {
    const encoding = new Encoding("line", lines, "light");
    for (const id of ["none", "unknown to the file"]) {
      const paint = encoding.paint(route(id), "bus");
      expect(paint).toMatchObject({ missing: true, published: null });
      expect(paint.fill).toBe(palettes.light.unpublished.bus);
    }
  });
});

describe("what colours mean", () => {
  const timetable = parseFeed({
    dayCount: 14,
    stops: STOPS,
    patterns: [LINE],
    trips: [
      {
        pattern: 0,
        start: 480,
        days: [0],
        times: [
          [0, 0],
          [10, 13],
          [20, 20],
        ],
      },
    ],
  });
  const lines = registry([line("R", { color: color() }), line("Q")]);

  it("gives every route its colours for moving and standing", () => {
    const { moving, standing, unpublished } = palettes.light;
    const blue = packed("#1565a8");
    const dull = packed(unpublished.rail);
    expect([...new Encoding("line", lines, "light").fills(timetable)]).toEqual([
      blue,
      blue,
      dull,
      dull,
    ]);
    const states = [packed(moving), packed(standing)];
    expect([...new Encoding("state", lines, "light").fills(timetable)]).toEqual([
      ...states,
      ...states,
    ]);
  });

  it("calculates them once", () => {
    const encoding = new Encoding("line", lines, "light");
    expect(encoding.fills(timetable)).toBe(encoding.fills(timetable));
  });

  it("falls back to the mode without the file, except where the file is not needed", () => {
    const by = COLOR_MODES.map((mode) => new Encoding(mode, null, "light").by);
    expect(by).toEqual(["mode", "mode", "category", "mode", "state"]);
    expect(new Encoding("line", null, "light").paint(route("R"), "rail").missing).toBe(false);
  });

  it("colours a selected way like its line, but not by a passing state", () => {
    expect(new Encoding("line", lines, "light").way(route("R"), "rail")).toBe("#1565a8");
    expect(new Encoding("state", lines, "light").way(route("R"), "rail")).toBeNull();
  });

  it("gives the largest operators a colour of their own", () => {
    const many = registry([
      ...["a", "b", "c"].map((id) => line(id, { agency: "Big" })),
      ...Array.from({ length: 9 }, (_, row) => line(`s${row}`, { agency: `Small ${row}` })),
    ]);
    const encoding = new Encoding("operator", many, "light");
    expect(encoding.operators[0]).toBe("Big");
    expect(encoding.operators).toHaveLength(palettes.light.operators.length);
    expect(encoding.paint(route("a"), "rail").fill).toBe(palettes.light.operators[0]);
    expect(encoding.paint(route("s8"), "rail").fill).toBe(palettes.light.otherOperator);
  });

  it("does not guess the group of a category it does not know", () => {
    expect(serviceGroup("IC")).toBe("intercity");
    expect(serviceGroup("ICX")).toBe("other");
  });
});

it.each(themes)("colours chosen here stand out from the %s map", (theme) => {
  const colors = palettes[theme];
  const chosen = [
    ...Object.values(colors.unpublished),
    ...SERVICE_GROUPS.map((group) => colors.categories[group]),
    ...colors.operators,
    colors.otherOperator,
    colors.moving,
    colors.standing,
  ];
  for (const fill of chosen) expect(contrast(fill, colors.land)).toBeGreaterThanOrEqual(3);
});
