import type { LineRole, PitchMode, SpotPosition } from "./types";

// Across a line, by how many players it holds (pages/game.md). Left to right.
const ACROSS: Readonly<Record<number, readonly number[]>> = {
  1: [50],
  2: [31, 69],
  3: [20, 50, 80],
  4: [14, 38, 62, 86],
  5: [10, 30, 50, 70, 90],
};

function acrossLine(count: number): readonly number[] {
  // Callers never pass more than five; spread evenly if one ever does.
  return (
    ACROSS[count] ??
    Array.from(
      { length: count },
      (_, index) => ((index + 1) * 100) / (count + 1),
    )
  );
}

function lineRole(index: number, lineCount: number): LineRole {
  if (lineCount === 1) {
    return "midfielder";
  }
  if (index === 0) {
    return "defender";
  }
  return index === lineCount - 1 ? "forward" : "midfielder";
}

type Point = {
  readonly xPct: number;
  readonly yPct: number;
  readonly lineRole: LineRole;
};

/** One side's points, keeper first, then each line from the keeper outward, left to right. */
function sidePoints(
  mode: PitchMode,
  lines: readonly number[],
): readonly Point[] {
  const lineCount = lines.length;
  const keeper: Point =
    mode === "two-sides"
      ? { xPct: 50, yPct: 7.5, lineRole: "keeper" }
      : { xPct: 50, yPct: 90, lineRole: "keeper" };
  const lineY = (index: number): number => {
    if (mode === "two-sides") {
      return lineCount === 1 ? 30.5 : 18 + (index * 25) / (lineCount - 1);
    }
    return lineCount === 1 ? 43 : 72 - (index * 58) / (lineCount - 1);
  };
  const outfield = lines.flatMap((count, index) =>
    acrossLine(count).map((xPct): Point => ({
      xPct,
      yPct: lineY(index),
      lineRole: lineRole(index, lineCount),
    })),
  );
  return [keeper, ...outfield];
}

/**
 * Where each slot from 1 to slotCount sits, in percent of the pitch (x from
 * the left edge, y from the top edge), or its place on the bench.
 *
 * two-sides: slots 1 to n are one side in the top half (keeper at y 7.5, lines
 * from 18 to 43), slots n+1 to 2n the same players mirrored in the bottom
 * half, and anything above 2n goes to the bench. one-team: the keeper at the
 * bottom (y 90), lines from 72 up to 14, and anything above n goes to the bench.
 */
export function spotPositions(
  mode: PitchMode,
  lines: readonly number[],
  slotCount: number,
): readonly SpotPosition[] {
  const side = sidePoints(mode, lines);
  const onPitch =
    mode === "two-sides"
      ? [
          ...side,
          ...side.map((point) => ({ ...point, yPct: 100 - point.yPct })),
        ]
      : side;
  const count = Math.max(0, Math.floor(slotCount));

  return Array.from({ length: count }, (_, index): SpotPosition => {
    const slotNo = index + 1;
    const point = onPitch[index];
    return point === undefined
      ? { slotNo, place: "bench", benchIndex: index - onPitch.length }
      : { slotNo, place: "pitch", ...point };
  });
}
