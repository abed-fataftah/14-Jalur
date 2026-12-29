"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Reorder, useDragControls, useReducedMotion } from "motion/react";
import { toast } from "sonner";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  GripVerticalIcon,
  PlusIcon,
} from "lucide-react";
import { cn } from "cn";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useQuickUndo } from "@/features/activity/components/use-quick-undo";
import { ConfirmSheet } from "@/features/booking/components/confirm-sheet";
import type { ActionResult } from "@/lib/errors";
import { dateWords } from "@/lib/game-time";
import { formatMoney } from "@/lib/money";
import { LAYOUT_SPRING } from "@/lib/motion-tokens";
import { moveWaiting, removeWaiting } from "../actions";
import type { WaitingRow, WaitingState } from "../queries";

type WaitlistManagerProps = {
  readonly gameId: string;
  readonly rows: readonly WaitingRow[];
  /** Bookings power holders, while the game is open and not started. */
  readonly tools: boolean;
  readonly timeZone: string;
  readonly currency: string;
  /** Opens the open spots for this person: Book in now (AC-21). */
  readonly onBookIn: (row: WaitingRow) => void;
  /** Opens Add a player in its waitlist mode (AC-19). */
  readonly onAdd: () => void;
  /** Says a result to screen readers. */
  readonly onSay: (message: string) => void;
};

/**
 * The owner's queue (spec 0010, AC-17 to AC-20): everyone waiting in order
 * with their state, moved by drag or by Move up and Move down, booked in by
 * hand, or removed after a confirm. A dropped row stays where it was put
 * while it saves, and goes back when the save fails.
 */
export function WaitlistManager({
  gameId,
  rows,
  tools,
  timeZone,
  currency,
  onBookIn,
  onAdd,
  onSay,
}: WaitlistManagerProps) {
  const t = useTranslations("waitlist.manager");
  const tAll = useTranslations();
  const router = useRouter();
  const quickUndo = useQuickUndo();
  const [order, setOrder] = useState<readonly string[] | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<WaitingRow | undefined>(undefined);
  const [, startTransition] = useTransition();

  const byId = new Map(rows.map((row) => [row.entryId, row]));
  const saved = rows.map((row) => row.entryId);
  const known = (order ?? saved).filter((id) => byId.has(id));
  // Someone who joined during a drag still shows, at the end.
  const shown = [...known, ...saved.filter((id) => !known.includes(id))];

  /** The refusal in words, or undefined when the write saved. */
  const refusal = (
    result: ActionResult<unknown> | undefined,
  ): string | undefined =>
    result === undefined
      ? tAll("ownerGame.notSaved")
      : result.ok
        ? undefined
        : tAll(result.messageKey);

  const saveOrder = (entryId: string, next: readonly string[]) => {
    if (busy || next.join() === saved.join()) {
      setOrder(undefined);
      return;
    }
    setOrder(next);
    setBusy(true);
    const place = next.indexOf(entryId);
    startTransition(async () => {
      const result = await moveWaiting({
        requestId: crypto.randomUUID(),
        gameId,
        entryId,
        beforeEntryId: next[place + 1],
      }).catch(() => undefined);
      // After the await: commit with the refreshed page the action brings.
      startTransition(() => {
        setBusy(false);
        setOrder(undefined);
        const problem = refusal(result);
        if (problem !== undefined) {
          toast.error(problem);
          onSay(problem);
          router.refresh();
          return;
        }
        onSay(
          t("moved", { name: byId.get(entryId)?.name ?? "", rank: place + 1 }),
        );
      });
    });
  };

  const step = (entryId: string, by: -1 | 1) => {
    const from = shown.indexOf(entryId);
    const to = from + by;
    if (busy || to < 0 || to >= shown.length) {
      return;
    }
    const rest = shown.filter((id) => id !== entryId);
    saveOrder(entryId, [...rest.slice(0, to), entryId, ...rest.slice(to)]);
  };

  const remove = (row: WaitingRow) => {
    setBusy(true);
    startTransition(async () => {
      const result = await removeWaiting({
        requestId: crypto.randomUUID(),
        gameId,
        entryId: row.entryId,
      }).catch(() => undefined);
      startTransition(() => {
        setBusy(false);
        setRemoving(undefined);
        const problem = refusal(result);
        if (problem !== undefined || result?.ok !== true) {
          toast.error(problem);
          onSay(problem ?? "");
          router.refresh();
          return;
        }
        const done = t("removed", { name: row.name });
        quickUndo(done, result.data.activityId, undefined);
        onSay(done);
      });
    });
  };

  return (
    <section
      aria-labelledby="owner-waitlist"
      data-testid="waitlist-manager"
      className="flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="owner-waitlist" className="type-h3">
          {t("title", { n: rows.length })}
        </h2>
        {tools ? (
          <Button
            type="button"
            variant="secondary"
            size="dense"
            onClick={onAdd}
          >
            <PlusIcon aria-hidden="true" />
            {t("add")}
          </Button>
        ) : undefined}
      </div>
      {rows.length === 0 ? (
        <p className="text-text-muted type-small">{t("empty")}</p>
      ) : (
        <>
          {tools && rows.length > 1 ? (
            <p className="text-text-muted type-small">{t("help")}</p>
          ) : undefined}
          <Reorder.Group
            as="ol"
            axis="y"
            values={[...shown]}
            onReorder={(next: string[]) => setOrder(next)}
            className="flex flex-col divide-y divide-hairline"
          >
            {shown.map((entryId, index) => {
              const row = byId.get(entryId);
              return row === undefined ? undefined : (
                <WaitingItem
                  key={entryId}
                  row={row}
                  rank={index + 1}
                  last={index === shown.length - 1}
                  tools={tools}
                  busy={busy}
                  timeZone={timeZone}
                  currency={currency}
                  onDrop={() => saveOrder(entryId, shown)}
                  onStep={(by) => step(entryId, by)}
                  onBookIn={() => onBookIn(row)}
                  onRemove={() => setRemoving(row)}
                />
              );
            })}
          </Reorder.Group>
        </>
      )}

      <ConfirmSheet
        open={removing !== undefined}
        onOpenChange={(open) => {
          if (!open) {
            setRemoving(undefined);
          }
        }}
        title={t("remove.title", { name: removing?.name ?? "" })}
        body={t("remove.body")}
        safeLabel={tAll("ownerGame.keep")}
        confirmLabel={t("remove.confirm")}
        onConfirm={() => {
          if (removing !== undefined) {
            remove(removing);
          }
        }}
        busy={busy}
      />
    </section>
  );
}

type WaitingItemProps = {
  readonly row: WaitingRow;
  readonly rank: number;
  readonly last: boolean;
  readonly tools: boolean;
  readonly busy: boolean;
  readonly timeZone: string;
  readonly currency: string;
  readonly onDrop: () => void;
  readonly onStep: (by: -1 | 1) => void;
  readonly onBookIn: () => void;
  readonly onRemove: () => void;
};

/**
 * One waiting person. The grip drags with a mouse or finger; Move up and
 * Move down do the same by keyboard and screen reader. At the ends and while
 * saving those buttons stay focusable and do nothing, so focus never jumps.
 */
function WaitingItem({
  row,
  rank,
  last,
  tools,
  busy,
  timeZone,
  currency,
  onDrop,
  onStep,
  onBookIn,
  onRemove,
}: WaitingItemProps) {
  const t = useTranslations("waitlist.manager");
  const tOwner = useTranslations("ownerGame");
  const controls = useDragControls();
  const reduceMotion = useReducedMotion() === true;
  const state = useStateWords(row.state, timeZone, currency);
  const first = rank === 1;

  return (
    <Reorder.Item
      as="li"
      value={row.entryId}
      dragListener={false}
      dragControls={controls}
      onDragEnd={onDrop}
      // Motion makes each row a tab stop that Space and the arrows reorder,
      // and never calls onDragEnd for it, so that order would not be saved.
      // Move up and Move down are the keyboard way.
      tabIndex={undefined}
      transition={{ layout: reduceMotion ? { duration: 0 } : LAYOUT_SPRING }}
      className="flex flex-col gap-2 bg-background py-3"
    >
      <div className="flex items-center gap-3">
        {tools ? (
          <span
            aria-hidden="true"
            data-testid="waiting-grip"
            onPointerDown={(event) => {
              if (!busy) {
                controls.start(event);
              }
            }}
            className="flex size-11 flex-none cursor-grab touch-none items-center justify-center text-text-muted"
          >
            <GripVerticalIcon className="size-5" />
          </span>
        ) : undefined}
        <Badge variant="neutral" className="min-w-8 tabular-nums">
          {rank}
        </Badge>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex flex-wrap items-center gap-2">
            <span className="truncate font-semibold">{row.name}</span>
            {row.walkUp ? (
              <Badge variant="neutral">{tOwner("walkUp")}</Badge>
            ) : undefined}
          </span>
          <span className="flex flex-wrap gap-x-2 text-text-muted type-small">
            {row.last4 === undefined ? undefined : (
              <span>{tOwner("phoneEnd", { last4: row.last4 })}</span>
            )}
            {state === undefined ? undefined : (
              <span
                className={cn(
                  "font-semibold tabular-nums",
                  row.state?.kind === "offered"
                    ? "text-highlight"
                    : "text-warning",
                )}
              >
                {state}
              </span>
            )}
          </span>
        </span>
      </div>
      {tools ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="secondary"
            size="icon"
            aria-label={t("upLabel", { name: row.name })}
            aria-disabled={first || busy}
            className="aria-disabled:opacity-50"
            onClick={() => onStep(-1)}
          >
            <ArrowUpIcon aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="icon"
            aria-label={t("downLabel", { name: row.name })}
            aria-disabled={last || busy}
            className="aria-disabled:opacity-50"
            onClick={() => onStep(1)}
          >
            <ArrowDownIcon aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="dense"
            aria-label={t("bookInLabel", { name: row.name })}
            disabled={busy}
            onClick={onBookIn}
          >
            {t("bookIn")}
          </Button>
          <Button
            type="button"
            variant="danger"
            size="dense"
            aria-label={tOwner("list.removeLabel", { name: row.name })}
            disabled={busy}
            onClick={onRemove}
          >
            {tOwner("list.remove")}
          </Button>
        </div>
      ) : undefined}
    </Reorder.Item>
  );
}

/** A row's state in words (AC-17), or undefined for someone simply waiting. */
function useStateWords(
  state: WaitingState,
  timeZone: string,
  currency: string,
): string | undefined {
  const t = useTranslations("waitlist.manager.state");
  const tNotify = useTranslations("notify");
  const locale = useLocale();
  if (state === undefined) {
    return undefined;
  }
  switch (state.kind) {
    case "offered": {
      const words = dateWords(state.until, timeZone, locale);
      return t("offered", {
        time: tNotify("when", {
          weekday: words.weekdayShort,
          day: words.day,
          month: words.monthShort,
          time: words.time,
        }),
      });
    }
    case "noPhone":
      return t("noPhone");
    case "owes":
      return t("owes", {
        amount: formatMoney(state.owedSen, currency, locale),
      });
    case "messageFailed":
      return t("messageFailed");
    case "noAnswer":
      return t("noAnswer");
  }
}
