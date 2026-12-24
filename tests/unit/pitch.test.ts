import { describe, expect, it } from "vitest";
import {
  FORMATION_PRESETS,
  generatedLines,
  parseFormation,
  resolveLines,
  type PlayersPerSide,
} from "@/lib/pitch/formations";
import { spotPositions } from "@/lib/pitch/positions";
import { projectSpot } from "@/lib/pitch/project";
import type { SpotPosition } from "@/lib/pitch/types";

// Spec 0003: AC-11 (positions) and AC-13 (tilt). Check values come from the
// spec's "Pitch positions" section.

const FORMATS = Object.keys(FORMATION_PRESETS).map(Number) as PlayersPerSide[];
const ACROSS: Record<number, number[]> = {
  1: [50],
  2: [31, 69],
  3: [20, 50, 80],
  4: [14, 38, 62, 86],
  5: [10, 30, 50, 70, 90],
};

function onPitch(positions: readonly SpotPosition[]) {
  return positions.flatMap((position) =>
    position.place === "pitch" ? [position] : [],
  );
}

function ys(positions: readonly SpotPosition[]): number[] {
  return onPitch(positions).map((position) => position.yPct);
}

describe("parseFormation", () => {
  it("accepts a formation whose lines add up to the outfield count", () => {
    expect(parseFormation("2-3-1", 7)).toEqual({ ok: true, lines: [2, 3, 1] });
    expect(parseFormation("4-2-3-1", 11)).toEqual({
      ok: true,
      lines: [4, 2, 3, 1],
    });
  });

  it.each([
    ["9-9", 7],
    ["2-3", 7],
    ["2-3-1", 11],
    ["6", 7],
    ["1-1-1-1-1", 6],
    ["", 7],
    ["2-3-1 ", 7],
    ["a-b", 5],
  ])("rejects %j for %i a side", (formation, players) => {
    expect(parseFormation(formation, players)).toEqual({
      ok: false,
      error: "invalid_formation",
    });
  });

  it("accepts every preset for its own format", () => {
    for (const format of FORMATS) {
      for (const preset of FORMATION_PRESETS[format]) {
        expect(parseFormation(preset, format).ok).toBe(true);
      }
    }
  });
});

describe("generatedLines", () => {
  it("uses the line counts by outfield size and puts extras nearest the keeper", () => {
    expect(generatedLines(2)).toEqual([1]);
    expect(generatedLines(3)).toEqual([1, 1]);
    expect(generatedLines(4)).toEqual([2, 1]);
    expect(generatedLines(5)).toEqual([2, 2]);
    expect(generatedLines(6)).toEqual([2, 2, 1]);
    expect(generatedLines(10)).toEqual([3, 3, 3]);
    expect(generatedLines(11)).toEqual([4, 3, 3]);
    expect(generatedLines(12)).toEqual([3, 3, 3, 2]);
  });

  it("never makes a line over five for the club's formats", () => {
    for (let players = 2; players <= 11; players += 1) {
      expect(Math.max(...generatedLines(players))).toBeLessThanOrEqual(5);
    }
  });

  it("gives no lines for a keeper only side and never throws", () => {
    expect(generatedLines(1)).toEqual([]);
    expect(generatedLines(0)).toEqual([]);
  });
});

describe("resolveLines", () => {
  it("falls back to the first preset, and to a generated formation, never throwing", () => {
    expect(resolveLines("9-9", 7)).toEqual([2, 3, 1]);
    expect(resolveLines(undefined, 10)).toEqual(generatedLines(10));
    const sum = (lines: readonly number[]) =>
      lines.reduce((total, count) => total + count, 0);
    expect(sum(resolveLines("9-9", 7))).toBe(6);
    expect(sum(resolveLines(undefined, 10))).toBe(9);
  });

  it("keeps a valid stored formation", () => {
    expect(resolveLines("3-1-2", 7)).toEqual([3, 1, 2]);
  });
});

describe("spotPositions, two sides", () => {
  it("matches the spec's check values for 2-3-1", () => {
    const positions = spotPositions("two-sides", [2, 3, 1], 14);
    const bySlot = new Map(onPitch(positions).map((p) => [p.slotNo, p.yPct]));
    expect(bySlot.get(1)).toBe(7.5);
    expect([bySlot.get(2), bySlot.get(3)]).toEqual([18, 18]);
    expect([bySlot.get(4), bySlot.get(5), bySlot.get(6)]).toEqual([
      30.5, 30.5, 30.5,
    ]);
    expect(bySlot.get(7)).toBe(43);
    expect(bySlot.get(8)).toBe(92.5);
    expect([bySlot.get(9), bySlot.get(10)]).toEqual([82, 82]);
    expect([bySlot.get(11), bySlot.get(12), bySlot.get(13)]).toEqual([
      69.5, 69.5, 69.5,
    ]);
    expect(bySlot.get(14)).toBe(57);
  });

  it("spaces four lines at 18, 26.33, 34.67 and 43, and two at 18 and 43", () => {
    const four = [...new Set(ys(spotPositions("two-sides", [4, 2, 3, 1], 11)))];
    expect(four[0]).toBe(7.5);
    expect(four[1]).toBe(18);
    expect(four[2]).toBeCloseTo(26.33, 2);
    expect(four[3]).toBeCloseTo(34.67, 2);
    expect(four[4]).toBe(43);
    expect([...new Set(ys(spotPositions("two-sides", [2, 2], 5)))]).toEqual([
      7.5, 18, 43,
    ]);
  });

  it("puts one line at 30.5", () => {
    expect(ys(spotPositions("two-sides", [1], 2))).toEqual([7.5, 30.5]);
  });

  it("orders each side keeper first, then each line left to right, and gives line roles", () => {
    const positions = onPitch(spotPositions("two-sides", [2, 3, 1], 14));
    expect(positions.slice(0, 7).map((p) => [p.xPct, p.lineRole])).toEqual([
      [50, "keeper"],
      [31, "defender"],
      [69, "defender"],
      [20, "midfielder"],
      [50, "midfielder"],
      [80, "midfielder"],
      [50, "forward"],
    ]);
    // The bottom half mirrors y and keeps x and the order.
    const top = positions.slice(0, 7);
    const bottom = positions.slice(7);
    expect(bottom.map((p) => p.xPct)).toEqual(top.map((p) => p.xPct));
    expect(bottom.map((p) => p.yPct)).toEqual(top.map((p) => 100 - p.yPct));
  });

  it("sends slots over two full sides to the bench", () => {
    const positions = spotPositions("two-sides", [2, 3, 1], 16);
    expect(onPitch(positions)).toHaveLength(14);
    expect(positions.slice(14)).toEqual([
      { slotNo: 15, place: "bench", benchIndex: 0 },
      { slotNo: 16, place: "bench", benchIndex: 1 },
    ]);
  });
});

describe("spotPositions, one team", () => {
  it("puts 4-3-3 at 90, 72, 43 and 14", () => {
    expect([...new Set(ys(spotPositions("one-team", [4, 3, 3], 11)))]).toEqual([
      90, 72, 43, 14,
    ]);
  });

  it("puts one line at 43 and sends slots over one side to the bench", () => {
    const positions = spotPositions("one-team", [1], 3);
    expect(ys(positions)).toEqual([90, 43]);
    expect(positions[2]).toEqual({ slotNo: 3, place: "bench", benchIndex: 0 });
  });
});

describe("spotPositions, every preset in both modes", () => {
  for (const format of FORMATS) {
    for (const preset of FORMATION_PRESETS[format]) {
      it(`${format} a side, ${preset}`, () => {
        const lines = resolveLines(preset, format);
        const lineCount = lines.length;
        const step = (span: number) =>
          lineCount === 1 ? 0 : span / (lineCount - 1);

        // Two sides: the top half by the rules, the bottom half mirrored.
        const two = spotPositions("two-sides", lines, format * 2);
        const expectedTop = [
          { xPct: 50, yPct: 7.5 },
          ...lines.flatMap((count, index) =>
            (ACROSS[count] ?? []).map((xPct) => ({
              xPct,
              yPct: lineCount === 1 ? 30.5 : 18 + index * step(25),
            })),
          ),
        ];
        const twoPoints = onPitch(two).map(({ xPct, yPct }) => ({
          xPct,
          yPct,
        }));
        expect(twoPoints).toHaveLength(format * 2);
        twoPoints.slice(0, format).forEach((point, index) => {
          expect(point.xPct).toBe(expectedTop[index]?.xPct);
          expect(point.yPct).toBeCloseTo(expectedTop[index]?.yPct ?? NaN, 10);
        });
        twoPoints.slice(format).forEach((point, index) => {
          expect(point.xPct).toBe(expectedTop[index]?.xPct);
          expect(point.yPct).toBeCloseTo(
            100 - (expectedTop[index]?.yPct ?? NaN),
            10,
          );
        });

        // One team: the keeper at the bottom, lines from 72 up to 14.
        const expectedOne = [
          { xPct: 50, yPct: 90 },
          ...lines.flatMap((count, index) =>
            (ACROSS[count] ?? []).map((xPct) => ({
              xPct,
              yPct: lineCount === 1 ? 43 : 72 - index * step(58),
            })),
          ),
        ];
        const one = onPitch(spotPositions("one-team", lines, format));
        expect(one).toHaveLength(format);
        expect(one[0]).toMatchObject({ lineRole: "keeper" });
        one.forEach((point, index) => {
          expect(point.xPct).toBe(expectedOne[index]?.xPct);
          expect(point.yPct).toBeCloseTo(expectedOne[index]?.yPct ?? NaN, 10);
        });
      });
    }
  }
});

describe("projectSpot", () => {
  const plane = { width: 480, height: 740 };

  it("leaves the centre where it is at scale 1", () => {
    expect(projectSpot({ xPct: 50, yPct: 50 }, plane)).toEqual({
      xPx: 0,
      yPx: 0,
      scale: 1,
    });
  });

  it("scales from about 0.92 at the far end to about 1.10 at the near end", () => {
    expect(projectSpot({ xPct: 50, yPct: 0 }, plane).scale).toBeCloseTo(
      0.92,
      2,
    );
    expect(projectSpot({ xPct: 50, yPct: 100 }, plane).scale).toBeCloseTo(
      1.1,
      2,
    );
  });

  it("follows the formula for an off centre point", () => {
    const angle = (20 * Math.PI) / 180;
    const x = (0.8 - 0.5) * 480;
    const y = (0.25 - 0.5) * 740;
    const scale = 1400 / (1400 - y * Math.sin(angle));
    const result = projectSpot({ xPct: 80, yPct: 25 }, plane);
    expect(result.xPx).toBeCloseTo(x * scale, 10);
    expect(result.yPx).toBeCloseTo(y * Math.cos(angle) * scale, 10);
    expect(result.scale).toBeCloseTo(scale, 10);
  });

  it("takes another tilt", () => {
    expect(
      projectSpot({ xPct: 50, yPct: 100 }, plane, {
        perspectivePx: 1400,
        angleDeg: 0,
      }).scale,
    ).toBe(1);
  });
});
