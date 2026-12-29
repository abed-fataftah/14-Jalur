import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { cn } from "cn";
import { buttonVariants } from "@/components/ui/button";
import { HandshakeIcon } from "lucide-react";
import { gamesWithHandoverFor } from "@/features/cancellations/queries";
import { GameCard, NextGameCard } from "@/features/games/components/game-card";
import { GamesSkeleton } from "@/features/games/components/games-skeleton";
import { listUpcomingGames, type ListedGame } from "@/features/games/queries";
import { OweBanner } from "@/features/payments/components/owe-banner";
import { holdsPower } from "@/lib/auth/admin-gate";
import { getCaller } from "@/lib/auth/caller";
import { getClubSettings } from "@/lib/club";
import { calendarWords, dateWords, weekStart } from "@/lib/game-time";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("games");
  return { title: t("title"), description: t("metaDescription") };
}

type Week = { readonly start: string; readonly games: readonly ListedGame[] };

/** Games grouped by the Monday of their week in club time, in list order. Pure. */
function byWeek(
  games: readonly ListedGame[],
  timeZone: string,
): readonly Week[] {
  return games.reduce<readonly Week[]>((weeks, game) => {
    const start = weekStart(game.startsAt, timeZone);
    const last = weeks.at(-1);
    return last !== undefined && last.start === start
      ? [...weeks.slice(0, -1), { start, games: [...last.games, game] }]
      : [...weeks, { start, games: [game] }];
  }, []);
}

// The games list (spec 0005, AC-11; pages/games.md). Public: anyone sees it.
export default async function GamesPage() {
  const t = await getTranslations("games");

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="type-title md:type-display">{t("title")}</h1>
        <p className="max-w-prose text-text-muted">{t("intro")}</p>
      </div>
      <Suspense fallback={<GamesSkeleton />}>
        <GamesList />
      </Suspense>
    </div>
  );
}

async function GamesList() {
  const caller = await getCaller();
  const [games, { timeZone, currency }, locale, t, offered] = await Promise.all(
    [
      listUpcomingGames(caller),
      getClubSettings(),
      getLocale(),
      getTranslations("games"),
      gamesWithHandoverFor(caller),
    ],
  );
  const canCreate = caller.kind === "person" && holdsPower(caller, "games");
  const next = games.find((game) => game.status === "open");
  const rest = games.filter((game) => game !== next);
  const weeks = byWeek(rest, timeZone);
  const cardProps = { timeZone, currency, locale };

  const newGame = canCreate ? (
    <Link
      href="/admin/games/new"
      className={cn(buttonVariants(), "self-start")}
    >
      {t("newGame")}
    </Link>
  ) : undefined;

  if (games.length === 0) {
    return (
      <>
        <OweBanner caller={caller} />
        <div className="flex flex-col items-start gap-3 rounded-lg border border-hairline bg-surface-1 p-6">
          <h2 className="type-h3">{t("empty.title")}</h2>
          <p className="text-text-muted">{t("empty.body")}</p>
          {newGame}
        </div>
      </>
    );
  }

  // Spec 0011, AC-26: a friend offered the caller their spot.
  const offeredGames = games.filter((game) => offered.has(game.id));

  return (
    <>
      <OweBanner caller={caller} />
      {offeredGames.map((game) => {
        const words = dateWords(game.startsAt, timeZone, locale);
        return (
          <Link
            key={game.id}
            href={`/g/${game.id}`}
            className="flex min-h-12 items-center gap-3 rounded-lg border border-highlight bg-surface-1 p-4 hover:bg-surface-2"
          >
            <HandshakeIcon
              aria-hidden="true"
              className="size-5 shrink-0 text-highlight"
            />
            <span>
              {t("handOverOffered", {
                weekday: words.weekdayShort,
                time: words.time,
              })}
            </span>
          </Link>
        );
      })}
      {newGame}
      {next === undefined ? undefined : (
        <NextGameCard game={next} {...cardProps} />
      )}
      {weeks.length === 0 ? undefined : (
        <section className="flex flex-col gap-5">
          <h2 className="type-h2">{t("comingUp")}</h2>
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            {weeks.map((week) => {
              const words = calendarWords(week.start, locale);
              return (
                <section key={week.start} className="flex flex-col gap-3">
                  <h3 className="text-text-muted type-label">
                    {t("weekOf", { day: words.day, month: words.monthLong })}
                  </h3>
                  <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-2">
                    {week.games.map((game) => (
                      <li key={game.id} className="flex">
                        <GameCard game={game} {...cardProps} />
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        </section>
      )}
    </>
  );
}
