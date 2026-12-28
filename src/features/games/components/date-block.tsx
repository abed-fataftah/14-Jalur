import { cn } from "cn";
import type { DateWords } from "@/lib/game-time";

type DateBlockProps = {
  readonly words: DateWords;
  readonly className?: string;
};

/** The weekday, day and month of a game, 52 wide. Read as part of the card's name. */
export function DateBlock({ words, className }: DateBlockProps) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex w-[52px] flex-none flex-col items-center rounded-sm border border-hairline bg-surface-1 py-1.5 text-center leading-none",
        className,
      )}
    >
      <span className="text-[11px] font-semibold text-text-muted uppercase">
        {words.weekdayShort}
      </span>
      <span className="font-display text-[26px] font-black tabular-nums">
        {words.day}
      </span>
      <span className="text-[11px] font-semibold text-text-muted uppercase">
        {words.monthShort}
      </span>
    </span>
  );
}
