import { useTranslations } from "next-intl";
import { cn } from "cn";
import type { PlayingRow } from "@/features/games/queries";

type PlayerListProps = {
  readonly bookedCount: number;
  readonly playerLimit: number;
  readonly positionsMatter: boolean;
  /** Names are shown to this caller (an active member of the club). */
  readonly namesShown: boolean;
  readonly playing: readonly PlayingRow[];
};

/**
 * "Playing {n} of {limit}" and who is in, in slot order (spec 0006, AC-1).
 * A visitor sees the heading and the count only. Your own row reads
 * "{name} (you)" and has the white edge, so colour is never the only signal.
 */
export function PlayerList({
  bookedCount,
  playerLimit,
  positionsMatter,
  namesShown,
  playing,
}: PlayerListProps) {
  const t = useTranslations();

  return (
    <section
      aria-labelledby="playing-heading"
      className="flex flex-col gap-3"
      data-testid="player-list"
    >
      <h2 id="playing-heading" className="type-h3">
        {t("game.playing", { n: bookedCount, limit: playerLimit })}
      </h2>
      {!namesShown ? (
        bookedCount === 0 ? (
          <p className="text-text-muted">{t("game.nobodyYet")}</p>
        ) : (
          <p className="text-text-muted">{t("game.signInToSee")}</p>
        )
      ) : playing.length === 0 ? (
        <p className="text-text-muted">{t("game.nobodyYet")}</p>
      ) : (
        <ol className="flex flex-col gap-1">
          {playing.map((row) => (
            <li
              key={row.slotNo}
              className={cn(
                "flex min-h-10 items-center gap-3 rounded-sm px-2 py-1",
                row.isYou && "border border-(--j-kit-white) bg-surface-2",
              )}
            >
              <span
                aria-hidden="true"
                className="size-7 flex-none rounded-full surface-gold"
              />
              <span className="min-w-0 flex-1 truncate font-semibold">
                {row.isYou ? t("game.you", { name: row.name }) : row.name}
              </span>
              {positionsMatter && row.role !== "any" ? (
                <span className="text-text-muted type-small">
                  {t(`role.${row.role}`)}
                </span>
              ) : undefined}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
