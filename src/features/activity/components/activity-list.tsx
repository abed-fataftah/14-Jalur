"use client";

import { useRef, useState, useTransition } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { HistoryIcon, Undo2Icon } from "lucide-react";
import { TextLink } from "@/components/text-link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { localParts } from "@/lib/game-time";
import { showMoreActivity } from "../actions";
import type { ActivityEntry, ActivityPage } from "../queries";
import type { ActivityFilter } from "../schemas";
import { useActivitySentence } from "./activity-sentence";
import { UndoConfirm } from "./undo-confirm";

type ActivityListProps = {
  readonly page: ActivityPage;
  readonly filter: ActivityFilter;
  /** The club time zone: every time here reads in club time. */
  readonly timeZone: string;
  /** The club currency: money changes read in it. */
  readonly currency: string;
  /** Leave the game link out where the list already sits on that game. */
  readonly showGame: boolean;
};

/**
 * The activity record (spec 0007, AC-4 and AC-5): newest first, one plain
 * sentence a row, who did it and when in club time, the game, its state
 * (undone, an undo, imported), and Undo when the caller may undo it. "Show
 * more" loads the next page and announces it.
 */
export function ActivityList({
  page,
  filter,
  timeZone,
  currency,
  showGame,
}: ActivityListProps) {
  const t = useTranslations("activity");
  const format = useFormatter();
  const sentence = useActivitySentence(currency);
  const [more, setMore] = useState<readonly ActivityEntry[]>([]);
  const [cursor, setCursor] = useState(page.nextCursor);
  const [undoing, setUndoing] = useState<ActivityEntry | undefined>(undefined);
  // The Undo button that opened the confirm. The confirm unmounts as it
  // closes, and the phone drawer can't hand focus back by then, so the list
  // puts it back on that button (while the row still shows it).
  const undoTrigger = useRef<HTMLButtonElement | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [loading, startLoading] = useTransition();
  // A refreshed first page replaces what "Show more" added.
  const [seenPage, setSeenPage] = useState(page);
  if (seenPage !== page) {
    setSeenPage(page);
    setMore([]);
    setCursor(page.nextCursor);
  }

  const rows = [...page.rows, ...more];
  const today = localParts(new Date(), timeZone).date;

  const when = (at: string): string => {
    const moment = new Date(at);
    return localParts(moment, timeZone).date === today
      ? format.dateTime(moment, { timeZone, timeStyle: "short" })
      : format.dateTime(moment, {
          timeZone,
          dateStyle: "medium",
          timeStyle: "short",
        });
  };

  const gameWhen = (at: string): string =>
    format.dateTime(new Date(at), {
      timeZone,
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
    });

  const who = (entry: ActivityEntry): string => {
    switch (entry.actor.kind) {
      case "person":
        return entry.actor.name ?? t("someone");
      case "system":
        return t("system");
      case "unknown":
        return t("beforeRecords");
    }
  };

  const closeUndo = () => {
    setUndoing(undefined);
    requestAnimationFrame(() => {
      if (undoTrigger.current?.isConnected === true) {
        undoTrigger.current.focus();
      }
    });
  };

  const showMore = () => {
    if (cursor === undefined) {
      return;
    }
    startLoading(async () => {
      const result = await showMoreActivity({ filter, cursor }).catch(
        () => undefined,
      );
      if (result?.ok !== true) {
        setAnnouncement(t("notLoaded"));
        return;
      }
      setMore((shown) => [...shown, ...result.data.rows]);
      setCursor(result.data.nextCursor);
      setAnnouncement(t("loaded", { n: result.data.rows.length }));
    });
  };

  return (
    <div className="flex flex-col gap-3">
      {rows.length === 0 ? (
        <p className="text-text-muted">{t("empty")}</p>
      ) : (
        <ul className="border-t border-hairline">
          {rows.map((entry) => {
            const words = sentence(entry.change, entry.people);
            return (
              <li
                key={entry.id}
                className="flex flex-col gap-2 border-b border-hairline py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <p className="font-semibold break-words">{words}</p>
                  <p className="text-text-muted type-small">
                    {who(entry)} ·{" "}
                    <time dateTime={entry.createdAt}>
                      {when(entry.createdAt)}
                    </time>
                  </p>
                  {entry.reason === undefined ? undefined : (
                    <p className="break-words text-text-muted type-small">
                      {t("reason", { reason: entry.reason })}
                    </p>
                  )}
                  {showGame && entry.game !== undefined ? (
                    <TextLink
                      href={`/admin/games/${entry.game.id}`}
                      className="w-fit type-small"
                      aria-label={t("gameLabel", {
                        field: entry.game.fieldName,
                        when: gameWhen(entry.game.startsAt),
                      })}
                    >
                      {t("game", {
                        field: entry.game.fieldName,
                        when: gameWhen(entry.game.startsAt),
                      })}
                    </TextLink>
                  ) : undefined}
                  {entry.undone === undefined ? undefined : (
                    <p className="flex items-start gap-1.5 type-small">
                      <Undo2Icon
                        aria-hidden="true"
                        className="mt-0.5 size-4 shrink-0"
                      />
                      <span>
                        {t("undoneBy", {
                          name: entry.undone.byName ?? t("someone"),
                          time: when(entry.undone.at),
                        })}
                      </span>
                    </p>
                  )}
                  {entry.imported ? (
                    <Badge variant="neutral">
                      <HistoryIcon aria-hidden="true" />
                      {t("imported")}
                    </Badge>
                  ) : undefined}
                </div>
                {entry.canUndo && entry.undone === undefined ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="dense"
                    className="self-start"
                    aria-label={t("undoLabel", { sentence: words })}
                    onClick={(event) => {
                      undoTrigger.current = event.currentTarget;
                      setUndoing(entry);
                    }}
                  >
                    <Undo2Icon aria-hidden="true" />
                    {t("undo")}
                  </Button>
                ) : undefined}
              </li>
            );
          })}
        </ul>
      )}

      {cursor === undefined ? undefined : (
        <Button
          type="button"
          variant="secondary"
          className="self-start"
          loading={loading}
          onClick={showMore}
        >
          {t("showMore")}
        </Button>
      )}

      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>

      {undoing === undefined ? undefined : (
        <UndoConfirm
          key={undoing.id}
          entry={undoing}
          sentence={sentence(undoing.change, undoing.people)}
          onClose={closeUndo}
          onSettled={setAnnouncement}
        />
      )}
    </div>
  );
}
