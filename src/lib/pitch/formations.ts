/** The formats the club plays, as players per side. */
export type PlayersPerSide = 5 | 6 | 7 | 8 | 9 | 11;

/**
 * The starting formations for each format, first one is the default
 * (design-handoff/decisions.md, "Starting presets"). Outfield lines only, from
 * the keeper outward: "2-3-1" is two defenders, three midfielders, one forward.
 */
export const FORMATION_PRESETS: Readonly<
  Record<PlayersPerSide, readonly string[]>
> = {
  5: ["1-2-1", "2-2", "2-1-1"],
  6: ["2-2-1", "3-2", "2-1-2"],
  7: ["2-3-1", "3-2-1", "3-1-2"],
  8: ["3-3-1", "2-4-1", "3-2-2"],
  9: ["3-3-2", "3-4-1", "4-3-1"],
  11: ["4-4-2", "4-3-3", "4-2-3-1", "3-5-2"],
};

const FORMATION_PATTERN = /^[1-5](-[1-5]){1,3}$/;

export type ParsedFormation =
  | { readonly ok: true; readonly lines: readonly number[] }
  | { readonly ok: false; readonly error: "invalid_formation" };

/**
 * Reads a formation such as "4-2-3-1". Valid when it has two to four lines of
 * one to five players and the lines add up to the outfield count.
 */
export function parseFormation(
  formation: string,
  playersPerSide: number,
): ParsedFormation {
  if (!FORMATION_PATTERN.test(formation)) {
    return { ok: false, error: "invalid_formation" };
  }
  const lines = formation.split("-").map(Number);
  const outfield = lines.reduce((sum, count) => sum + count, 0);
  return outfield === playersPerSide - 1
    ? { ok: true, lines }
    : { ok: false, error: "invalid_formation" };
}

/**
 * A formation made up from the player count, for a format with no preset or
 * a bad stored formation. One line for one outfield player, two lines for two
 * to four, three lines for five to ten, four above that. Players are shared
 * out evenly, any extra going to the lines nearest the keeper first.
 */
export function generatedLines(playersPerSide: number): readonly number[] {
  const outfield = Math.max(0, Math.floor(playersPerSide) - 1);
  if (outfield === 0) {
    return [];
  }
  const lineCount =
    outfield === 1 ? 1 : outfield <= 4 ? 2 : outfield <= 10 ? 3 : 4;
  const base = Math.floor(outfield / lineCount);
  const extra = outfield % lineCount;
  return Array.from({ length: lineCount }, (_, index) =>
    index < extra ? base + 1 : base,
  );
}

function isPresetFormat(value: number): value is PlayersPerSide {
  return Object.hasOwn(FORMATION_PRESETS, value);
}

/**
 * The lines to draw: the stored formation when it is valid, else the first
 * preset for the format, else a generated one. Never throws.
 */
export function resolveLines(
  formation: string | undefined,
  playersPerSide: number,
): readonly number[] {
  if (formation !== undefined) {
    const parsed = parseFormation(formation, playersPerSide);
    if (parsed.ok) {
      return parsed.lines;
    }
  }
  if (isPresetFormat(playersPerSide)) {
    const [first] = FORMATION_PRESETS[playersPerSide];
    if (first !== undefined) {
      const parsed = parseFormation(first, playersPerSide);
      if (parsed.ok) {
        return parsed.lines;
      }
    }
  }
  return generatedLines(playersPerSide);
}
