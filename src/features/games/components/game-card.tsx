import { useTranslations } from "next-intl";
import { cn } from "cn";
import { StatusChip, type StatusKind } from "@/components/status-chip";
import { dateWords } from "@/lib/game-time";
import { formatMoney } from "@/lib/money";
import type { ListedGame } from "../queries";
import { DateBlock } from "./date-block";
import { MiniPitch } from "./mini-pitch";
import { TrackedLink } from "./tracked-link";

type CardProps = {
  readonly game: ListedGame;
  readonly timeZone: string;
  readonly currency: string;
  readonly locale: string;
};

const CARD_LINK =
  "group flex w-full min-w-0 rounded-lg border border-hairline bg-surface-1 transition-colors duration-(--dur-fast-2) ease-(--ease-standard) hover:border-edge focus-visible:border-edge";

/**
 * The words every card shows. The link is named by its visible text (WCAG
 * 2.5.3), so a screen reader hears the name, date, meta and spots left.
 */
function useCardText({ game, timeZone, currency, locale }: CardProps) {
  const t = useTranslations("games");
  const words = dateWords(game.startsAt, timeZone, locale);
  const format = t("format", { n: game.playersPerSide });
  const price = formatMoney(game.priceSen, currency, locale);
  const cancelled = game.status === "cancelled";
  const status = cancelled
    ? t("cancelled")
    : game.onNow
      ? t("onNow")
      : game.spotsLeft === 0
        ? t("full")
        : t("spotsLeft", { n: game.spotsLeft });
  // "You're in", else the waitlist state (spec 0010, AC-27).
  const chip: StatusKind | undefined =
    game.ownSlot !== undefined ? "in" : game.waiting;
  // The date block is decoration, so the full date is read from this instead.
  const date = t("date", {
    weekday: words.weekdayLong,
    day: words.day,
    month: words.monthLong,
  });
  return {
    words,
    meta: t("meta", { time: words.time, format, price }),
    status,
    cancelled,
    chip,
    date,
  };
}

/** The soonest open game, big, at the top of the list. */
export function NextGameCard(props: CardProps) {
  const t = useTranslations("games");
  const { game } = props;
  const text = useCardText(props);

  return (
    <TrackedLink
      href={`/g/${game.id}`}
      event="game_opened"
      className={cn(
        CARD_LINK,
        "items-center justify-between gap-4 p-4 md:px-8 md:py-7",
      )}
    >
      <span className="flex min-w-0 flex-col gap-2">
        <span className="text-highlight type-label">{t("next")}</span>
        <span className="flex items-center gap-3">
          <DateBlock words={text.words} />
          <span className="flex min-w-0 flex-col gap-1">
            <span className="text-balance type-h3 md:type-h2">{game.name}</span>
            <span className="sr-only">{text.date}</span>
            <span className="text-text-muted type-small">{text.meta}</span>
            <span className="text-text-muted type-small">{game.fieldName}</span>
          </span>
        </span>
        <span className="flex flex-wrap items-center gap-3">
          <span className="text-highlight type-number tabular-nums">
            {text.status}
          </span>
          {text.chip === undefined ? undefined : (
            <StatusChip kind={text.chip} />
          )}
        </span>
      </span>
      <MiniPitch
        formation={game.formation}
        playersPerSide={game.playersPerSide}
        playerLimit={game.playerLimit}
        takenSlots={game.takenSlots}
        ownSlot={game.ownSlot}
        tilted
        className="h-[150px] w-[112px] md:h-[250px] md:w-[190px]"
      />
    </TrackedLink>
  );
}

/** A game under "Coming up": wide under 768, a tall pitch card from 768. */
export function GameCard(props: CardProps) {
  const { game } = props;
  const text = useCardText(props);

  return (
    <TrackedLink
      href={`/g/${game.id}`}
      event="game_opened"
      className={cn(
        CARD_LINK,
        "items-center gap-3 p-3 md:flex-col md:items-stretch md:gap-0 md:p-0",
      )}
    >
      <DateBlock words={text.words} className="md:hidden" />
      <span className="relative hidden items-center justify-center rounded-t-lg bg-night py-4 md:flex">
        <DateBlock
          words={text.words}
          className="absolute top-3 left-3 bg-surface-2"
        />
        <MiniPitch
          formation={game.formation}
          playersPerSide={game.playersPerSide}
          playerLimit={game.playerLimit}
          takenSlots={game.takenSlots}
          ownSlot={game.ownSlot}
          tilted={false}
          className={cn("h-[220px] w-[170px]", text.cancelled && "opacity-60")}
        />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1 md:p-4">
        <span className="truncate type-h3 md:text-[26px]">{game.name}</span>
        <span className="sr-only">{text.date}</span>
        <span className="text-text-muted type-small">{text.meta}</span>
        <span className="flex flex-wrap items-center gap-2 pt-1">
          <span
            className={cn(
              "font-semibold tabular-nums md:text-[30px] md:type-number",
              text.cancelled ? "text-danger" : "text-highlight",
            )}
          >
            {text.status}
          </span>
          {text.chip === undefined ? undefined : (
            <StatusChip kind={text.chip} />
          )}
        </span>
      </span>
      <MiniPitch
        formation={game.formation}
        playersPerSide={game.playersPerSide}
        playerLimit={game.playerLimit}
        takenSlots={game.takenSlots}
        ownSlot={game.ownSlot}
        tilted={false}
        className={cn(
          "h-[94px] w-[72px] min-[360px]:h-[112px] min-[360px]:w-[86px] md:hidden",
          // Cancelled: only the pitch fades, like the game page. Faded words
          // would fall under AA contrast (AC-11, AC-16).
          text.cancelled && "opacity-60",
        )}
      />
    </TrackedLink>
  );
}
