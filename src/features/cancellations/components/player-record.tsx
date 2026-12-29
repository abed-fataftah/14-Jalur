import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/badge";
import { getClubSettings } from "@/lib/club";
import { dateWords, gameName, type AutoName } from "@/lib/game-time";
import type { PlayerRecord, RecordGame, RecordList } from "../queries";

type PlayerRecordViewProps = {
  readonly record: PlayerRecord;
  /** Which lists show: all four for admins, no shows and late drops on /me. */
  readonly lists: readonly RecordList[];
  /** Who can see this, in one line. */
  readonly intro: string;
  /** Where the page links point; the page number goes in ?record=. */
  readonly path: string;
  /** Game names link to the owner game page. */
  readonly linkGames: boolean;
};

const ROW =
  "flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-hairline py-2";

/**
 * A player's record (spec 0011, AC-13, AC-14): each list with its count in
 * the last 6 months and all time, then the games behind it, newest first,
 * 30 a page. Refilled and let off late drops, let off no shows and late
 * payments still open are tagged. No count limits anything by itself.
 */
export async function PlayerRecordView({
  record,
  lists,
  intro,
  path,
  linkGames,
}: PlayerRecordViewProps) {
  const [t, tGames, locale, { timeZone }] = await Promise.all([
    getTranslations("cancellations.record"),
    getTranslations("games"),
    getLocale(),
    getClubSettings(),
  ]);
  const autoName: AutoName = (values) => tGames("autoName", values);
  const more = lists.some((list) => record.lists[list].more);
  const pageHref = (page: number) =>
    page === 0 ? path : `${path}?record=${page}`;

  const line = (game: RecordGame) => {
    const words = dateWords(game.startsAt, timeZone, locale);
    const name = gameName(game, timeZone, autoName, locale);
    return (
      <li key={game.gameId} className={ROW}>
        <span className="flex flex-col">
          {linkGames ? (
            <Link
              href={`/admin/games/${game.gameId}`}
              className="font-semibold underline underline-offset-4 hover:text-highlight"
            >
              {name}
            </Link>
          ) : (
            <span className="font-semibold">{name}</span>
          )}
          <time dateTime={game.startsAt} className="text-text-muted type-small">
            {t("date", {
              weekday: words.weekdayShort,
              day: words.day,
              month: words.monthShort,
            })}
          </time>
        </span>
        <span className="flex flex-wrap gap-2">
          {game.refilled ? (
            <Badge variant="neutral">{t("refilled")}</Badge>
          ) : undefined}
          {game.letOff ? (
            <Badge variant="neutral">{t("letOff")}</Badge>
          ) : undefined}
          {game.stillOpen ? (
            <Badge variant="neutral">{t("stillOpen")}</Badge>
          ) : undefined}
        </span>
      </li>
    );
  };

  return (
    <section
      aria-labelledby="record-title"
      className="flex max-w-xl flex-col gap-4"
    >
      <div className="flex flex-col gap-1">
        <h2 id="record-title" className="type-h2">
          {t("title")}
        </h2>
        <p className="text-text-muted">{intro}</p>
      </div>
      {lists.map((list) => {
        const section = record.lists[list];
        const id = `record-${list}`;
        return (
          <section key={list} aria-labelledby={id} className="flex flex-col">
            <h3
              id={id}
              className="flex flex-wrap items-baseline justify-between gap-x-4 type-h3"
            >
              {t(`list.${list}`)}
              <span className="font-normal text-text-muted tabular-nums type-small">
                {t("count", { recent: section.recent, all: section.all })}
              </span>
            </h3>
            {section.games.length === 0 ? (
              <p className="py-2 text-text-muted">{t("none")}</p>
            ) : (
              <ul>{section.games.map(line)}</ul>
            )}
          </section>
        );
      })}
      {more || record.page > 0 ? (
        <nav className="flex gap-6">
          {record.page > 0 ? (
            <Link
              href={pageHref(record.page - 1)}
              className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-highlight"
            >
              {t("newer")}
            </Link>
          ) : undefined}
          {more ? (
            <Link
              href={pageHref(record.page + 1)}
              className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-highlight"
            >
              {t("older")}
            </Link>
          ) : undefined}
        </nav>
      ) : undefined}
    </section>
  );
}
