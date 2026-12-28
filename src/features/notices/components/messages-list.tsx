"use client";

import { useId, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { dateWords } from "@/lib/game-time";
import { retryNotice, showMoreMessages } from "../actions";
import type { MessageItem, MessagePage } from "../queries";
import type { MessagesFilter } from "../schemas";
import { useFocusRow } from "./use-focus-row";

type MessagesListProps = {
  readonly first: MessagePage;
  readonly filter: MessagesFilter;
  readonly timeZone: string;
};

type BadgeVariant = "neutral" | "success" | "warning" | "danger";

/** The badge colour for a status. A badge always carries a word too. Pure. */
export function statusVariant(item: MessageItem): BadgeVariant {
  switch (item.status) {
    case "failed":
      return "danger";
    case "delivered":
    case "read":
      return "success";
    case "waiting":
      return "warning";
    case "sent":
    case "opted_out":
    case "no_recipient":
    case "not_needed":
    case "replaced":
      return "neutral";
  }
}

/**
 * The owner's Messages screen (spec 0009, AC-21): failed notices by
 * default, or all of them. The filter lives in the address. The rows are
 * keyed by it, so a new filter starts a fresh list, while the chips stay in
 * place and keep the keyboard focus (AC-27).
 */
export function MessagesList({ first, filter, timeZone }: MessagesListProps) {
  const t = useTranslations("messagesAdmin");
  const router = useRouter();
  const pathname = usePathname();
  const filterId = useId();
  const [navigating, startNavigation] = useTransition();

  const pick = (value: string | undefined) => {
    const next: MessagesFilter = value === "all" ? "all" : "failed";
    if (next === filter) {
      return;
    }
    startNavigation(() => {
      router.replace(next === "all" ? `${pathname}?show=all` : pathname, {
        scroll: false,
      });
    });
  };

  return (
    <div className="flex flex-col gap-5" aria-busy={navigating}>
      <div className="flex flex-col gap-2">
        <span id={filterId} className="type-label">
          {t("show")}
        </span>
        <ToggleGroup
          aria-labelledby={filterId}
          value={[filter]}
          onValueChange={(value) => pick(value[0])}
        >
          <ToggleGroupItem value="failed">{t("failed")}</ToggleGroupItem>
          <ToggleGroupItem value="all">{t("all")}</ToggleGroupItem>
        </ToggleGroup>
      </div>

      <MessageRows
        key={filter}
        first={first}
        filter={filter}
        timeZone={timeZone}
      />
    </div>
  );
}

/**
 * The rows, newest first with "Show more". Retry sends a failed notice
 * again; the row then shows as waiting and takes the focus its button had,
 * and the nav count is read again.
 */
function MessageRows({ first, filter, timeZone }: MessagesListProps) {
  const t = useTranslations("messagesAdmin");
  const tAll = useTranslations();
  const tNotify = useTranslations("notify");
  const locale = useLocale();
  const router = useRouter();
  const [items, setItems] = useState<readonly MessageItem[]>(first.items);
  const [cursor, setCursor] = useState(first.nextCursor);
  const [loadFailed, setLoadFailed] = useState(false);
  const [retrying, setRetrying] = useState<string | undefined>(undefined);
  const [pending, startTransition] = useTransition();
  const { rowRef, focusRow } = useFocusRow();

  const showMore = () => {
    if (cursor === undefined) {
      return;
    }
    startTransition(async () => {
      const result = await showMoreMessages({ filter, cursor }).catch(
        () => undefined,
      );
      if (result?.ok !== true) {
        setLoadFailed(true);
        return;
      }
      setLoadFailed(false);
      setItems((shown) => [...shown, ...result.data.items]);
      setCursor(result.data.nextCursor);
      // On the last page the button goes away; its place is the first new row.
      focusRow(result.data.items[0]?.id);
    });
  };

  const retry = (item: MessageItem) => {
    setRetrying(item.id);
    void retryNotice({ requestId: crypto.randomUUID(), noticeId: item.id })
      .catch(() => undefined)
      .then((result) => {
        setRetrying(undefined);
        if (result?.ok === true) {
          toast.success(t("retried"));
          focusRow(item.id);
          setItems((shown) =>
            shown.map((one) =>
              one.id === item.id
                ? {
                    ...one,
                    status: "waiting",
                    failureReason: undefined,
                    heldUntil: undefined,
                    statusAt: new Date().toISOString(),
                  }
                : one,
            ),
          );
        } else {
          toast.error(tAll(result?.messageKey ?? "errors.general"));
        }
        router.refresh();
      });
  };

  const statusWord = (item: MessageItem): string => {
    if (item.heldUntil !== undefined) {
      return t("status.held", {
        time: dateWords(item.heldUntil, timeZone, locale).time,
      });
    }
    switch (item.status) {
      case "waiting":
      case "sent":
      case "delivered":
      case "read":
      case "failed":
      case "opted_out":
        return t(`status.${item.status}`);
      case "no_recipient":
      case "not_needed":
      case "replaced":
        // Never listed (the read leaves them out); kept so the switch is whole.
        return t("status.sent");
    }
  };

  return (
    <>
      {items.length === 0 ? (
        <p className="rounded-lg border border-hairline bg-surface-1 px-4 py-6 text-text-muted md:px-5">
          {filter === "failed" ? t("emptyFailed") : t("emptyAll")}
        </p>
      ) : (
        <ul className="flex flex-col overflow-hidden rounded-lg border border-hairline bg-surface-1">
          {items.map((item) => {
            const at = dateWords(item.statusAt, timeZone, locale);
            return (
              <li
                key={item.id}
                ref={rowRef(item.id)}
                tabIndex={-1}
                className="flex flex-col gap-3 border-b border-hairline px-4 py-4 last:border-b-0 md:flex-row md:items-start md:gap-5 md:px-5"
              >
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <p className="flex flex-wrap items-baseline gap-x-2 text-text">
                    <span className="font-semibold">{item.displayName}</span>
                    <span className="text-text-muted type-small">
                      {item.last4 === undefined
                        ? t("noPhone")
                        : t("phoneEnding", { last4: item.last4 })}
                    </span>
                  </p>
                  <p className="text-text">
                    {t(`kind.${item.kind}`)}
                    {item.aboutName === undefined ? undefined : (
                      <span className="text-text-muted">
                        {" "}
                        {t("forName", { name: item.aboutName })}
                      </span>
                    )}
                  </p>
                  <p className="flex flex-wrap items-center gap-2 text-text-muted type-small">
                    <Badge variant={statusVariant(item)}>
                      {statusWord(item)}
                    </Badge>
                    <time dateTime={item.statusAt}>
                      {tNotify("when", {
                        weekday: at.weekdayShort,
                        day: at.day,
                        month: at.monthShort,
                        time: at.time,
                      })}
                    </time>
                  </p>
                  {item.failureReason === undefined ? undefined : (
                    <p className="text-text-muted type-small">
                      {t(`reason.${item.failureReason}`)}
                    </p>
                  )}
                </div>
                {item.status === "failed" ? (
                  <Button
                    variant="secondary"
                    className="self-start"
                    loading={retrying === item.id}
                    disabled={retrying !== undefined}
                    aria-label={t("retryFor", { name: item.displayName })}
                    onClick={() => retry(item)}
                  >
                    {t("retry")}
                  </Button>
                ) : undefined}
              </li>
            );
          })}
        </ul>
      )}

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
    </>
  );
}
