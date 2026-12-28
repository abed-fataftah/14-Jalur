import { cn } from "cn";
import { resolveLines } from "@/lib/pitch/formations";
import { spotPositions } from "@/lib/pitch/positions";

type MiniPitchProps = {
  readonly formation: string;
  readonly playersPerSide: number;
  readonly playerLimit: number;
  readonly takenSlots: readonly number[];
  /** The viewer's own slot, drawn in white. */
  readonly ownSlot: number | undefined;
  /** Leans back from 768 wide (the next game card). */
  readonly tilted: boolean;
  readonly className?: string;
};

/**
 * A small pitch with a dot per pitch spot: open spots as rings, taken ones
 * filled, the viewer's own in white. Decoration only, hidden from screen
 * readers: the card's text carries the numbers (pages/games.md).
 */
export function MiniPitch({
  formation,
  playersPerSide,
  playerLimit,
  takenSlots,
  ownSlot,
  tilted,
  className,
}: MiniPitchProps) {
  const taken = new Set(takenSlots);
  const dots = spotPositions(
    "two-sides",
    resolveLines(formation, playersPerSide),
    playerLimit,
  ).flatMap((position) => (position.place === "pitch" ? [position] : []));

  return (
    <div
      aria-hidden="true"
      className={cn(
        "relative flex-none overflow-hidden rounded-sm turf",
        tilted &&
          "md:[transform:perspective(600px)_rotateX(18deg)] md:shadow-(--j-shadow-pitch)",
        className,
      )}
    >
      <div className="absolute inset-0 flood" />
      <div className="pitch-line inset-1.5 rounded-[3px] border" />
      <div className="pitch-line top-1/2 right-1.5 left-1.5 border border-x-0 border-b-0" />
      <div className="pitch-line top-1/2 left-1/2 aspect-square w-1/4 -translate-x-1/2 -translate-y-1/2 rounded-full border" />
      {dots.map((dot) => {
        const own = dot.slotNo === ownSlot;
        return (
          <span
            key={dot.slotNo}
            className={cn(
              "absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full border border-pitch-line",
              own
                ? "size-2.5 border-(--j-kit-white) bg-(--j-kit-white) shadow-[0_0_0_2px_var(--j-highlight)]"
                : taken.has(dot.slotNo)
                  ? "bg-pitch-line"
                  : "bg-transparent",
            )}
            style={{ left: `${dot.xPct}%`, top: `${dot.yPct}%` }}
          />
        );
      })}
    </div>
  );
}
