"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { ChevronRightIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { dateWords } from "@/lib/game-time";
import { noticeAboutName } from "@/lib/notify/kinds";
import { markNoticesRead, showMoreNotices } from "../actions";
import type { NoticeItem, NoticePage } from "../queries";
import { useNoticeSentence } from "./notice-sentence";
import { useFocusRow } from "./use-focus-row";

type NoticeListProps = {
  readonly first: NoticePage;
  readonly timeZone: string;
  readonly currency: string;
};

/** The ids of the unread notices on a page, to mark as read. Pure. */
export function unreadIds(items: readonly NoticeItem[]): readonly string[] {
  return items.filter((item) => !item.read).map((item) => item.id);
}

/**
 * The caller's notices, newest first, with "Show more" (AC-16). Opening the
 * page marks as read exactly the notices it loaded; the list keeps showing
 * them as new for this visit, while the bell reads its count again.
 */
export function NoticeList({ first, timeZone, currency }: NoticeListProps) {
  const t = useTranslations("notices");
  const tNotify = useTranslations("notify");
  const locale = useLocale();
  const sentence = useNoticeSentence(timeZone, currency);
  const [items, setItems] = useState<readonly NoticeItem[]>(first.items);
  const [cursor, setCursor] = useState(first.nextCursor);
  const [loadFailed, setLoadFailed] = useState(false);
  const [pending, startTransition] = useTransition();
  const marked = useRef(false);
  const { rowRef, focusRow } = useFocusRow();

  useEffect(() => {
    if (marked.current) {
      return;
    }
    marked.current = true;
    const ids = unreadIds(first.items);
    if (ids.length > 0) {
      // If this is lost they stay unread, and the next visit marks them.
      void markNoticesRead({ noticeIds: [...ids] }).catch(() => undefined);
    }
  }, [first.items]);

  const showMore = () => {
    if (cursor === undefined) {
      return;
    }
    startTransition(async () => {
      const result = await showMoreNotices({ cursor }).catch(() => undefined);
      if (result?.ok !== true) {
        setLoadFailed(true);
        return;
      }
      setLoadFailed(false);
      setItems((shown) => [...shown, ...result.data.items]);
      setCursor(result.data.nextCursor);
      // On the last page the button goes away; its place is the first new row.
      focusRow(result.data.items[0]?.id);
      const ids = unreadIds(result.data.items);
      if (ids.length > 0) {
        // If this is lost they stay unread, and the next visit marks them.
        void markNoticesRead({ noticeIds: [...ids] }).catch(() => undefined);
      }
    });
  };

  const heldTime = (item: NoticeItem): string | undefined =>
    item.heldUntil === undefined
      ? undefined
      : dateWords(item.heldUntil, timeZone, locale).time;

  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col overflow-hidden rounded-lg border border-hairline bg-surface-1">
        {items.map((item) => {
          const created = dateWords(item.createdAt, timeZone, locale);
          const held = heldTime(item);
          const notSent =
            item.status === "failed" || item.status === "no_recipient";
          const meta = [
            held === undefined ? undefined : t("held", { time: held }),
            notSent ? t("notSent") : undefined,
          ].filter((part) => part !== undefined);
          const aboutName = noticeAboutName(item.values);
          return (
            <li
              key={item.id}
              className="border-b border-hairline last:border-b-0"
            >
              <Link
                ref={rowRef(item.id)}
                href={item.href}
                className="flex min-h-16 items-start gap-3 px-4 py-3 transition-colors duration-(--dur-fast-2) ease-(--ease-standard) hover:bg-surface-2 md:px-5"
              >
                <span
                  aria-hidden="true"
                  className={
                    item.read
                      ? "mt-2 size-2 flex-none rounded-full"
                      : "mt-2 size-2 flex-none rounded-full bg-highlight"
                  }
                />
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex flex-wrap items-center gap-2">
                    {item.read ? undefined : (
                      <Badge variant="highlight">{t("unread")}</Badge>
                    )}
                    {aboutName === undefined ? undefined : (
                      <Badge>{t("forName", { name: aboutName })}</Badge>
                    )}
                  </span>
                  <span className="text-text">{sentence(item.values)}</span>
                  <span className="text-text-muted type-small">
                    <time dateTime={item.createdAt}>
                      {tNotify("when", {
                        weekday: created.weekdayShort,
                        day: created.day,
                        month: created.monthShort,
                        time: created.time,
                      })}
                    </time>
                    {meta.map((part) => (
                      <span key={part}>
                        {t("separator")}
                        {part}
                      </span>
                    ))}
                  </span>
                </span>
                <ChevronRightIcon
                  aria-hidden="true"
                  className="mt-1 size-5 flex-none text-text-muted"
                />
              </Link>
            </li>
          );
        })}
      </ul>

      {loadFailed ? (
        <p role="alert" className="text-danger type-small">
          {t("loadFailed")}
        </p>
      ) : undefined}

      {cursor === undefined ? undefined : (
        <Button
          variant="secondary"
          className="self-center"
          loading={pending}
          onClick={showMore}
        >
          {pending ? t("loadingMore") : t("showMore")}
        </Button>
      )}
    </div>
  );
}
