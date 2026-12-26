import { parseFormation } from "./formations";
import type { SpotRole } from "./types";

export type SlotRole = { readonly slotNo: number; readonly role: SpotRole };

function lineRole(index: number, lineCount: number): SpotRole {
  if (lineCount === 1) {
    return "midfielder";
  }
  if (index === 0) {
    return "defender";
  }
  return index === lineCount - 1 ? "forward" : "midfielder";
}

/**
 * The role of every slot from 1 to playerLimit, the TypeScript twin of
 * app.spot_roles (spec 0005, AC-2), used by the form preview. Slots 1 to n
 * are one side: the keeper, then each line from the keeper outward, left to
 * right. Slots n+1 to 2n are the same side again. Slots above 2n are the
 * bench, "any". With positions matter off, or a formation that does not fit,
 * every spot is "any". Pure.
 */
export function spotRoles(
  playersPerSide: number,
  formation: string,
  playerLimit: number,
  positionsMatter: boolean,
): readonly SlotRole[] {
  const parsed = parseFormation(formation, playersPerSide);
  const side: readonly SpotRole[] = parsed.ok
    ? [
        "keeper",
        ...parsed.lines.flatMap((count, index) =>
          Array.from({ length: count }, () =>
            lineRole(index, parsed.lines.length),
          ),
        ),
      ]
    : [];
  const count = Math.max(0, Math.floor(playerLimit));

  return Array.from({ length: count }, (_, index): SlotRole => {
    const slotNo = index + 1;
    const named =
      positionsMatter && slotNo <= 2 * playersPerSide
        ? side[index % playersPerSide]
        : undefined;
    return { slotNo, role: named ?? "any" };
  });
}
