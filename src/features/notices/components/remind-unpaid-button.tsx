"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { BellRingIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { dateWords } from "@/lib/game-time";
import { remindUnpaid } from "../actions";
import type { UnpaidReminderState } from "../queries";

type RemindUnpaidButtonProps = {
  readonly gameId: string;
  readonly state: UnpaidReminderState;
  readonly timeZone: string;
};

/**
 * Remind unpaid on the owner game view (spec 0009, AC-12): one tap sends a
 * payment reminder to everyone who still owes for the game. It works once
 * per game per day; after that it stays off and says how many were reminded
 * and when, or until when quiet hours hold the messages. The request id
 * stays the same until a tap succeeds, so a retry after a lost answer
 * reminds once.
 */
export function RemindUnpaidButton({
  gameId,
  state,
  timeZone,
}: RemindUnpaidButtonProps) {
  const t = useTranslations("notices.remind");
  const tAll = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const statusId = useId();
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [pending, startTransition] = useTransition();
  const time = (iso: string): string => dateWords(iso, timeZone, locale).time;

  const status =
    state.remindedToday > 0 && state.at !== undefined
      ? state.heldUntil === undefined
        ? t("done", { count: state.remindedToday, time: time(state.at) })
        : t("held", {
            count: state.remindedToday,
            time: time(state.heldUntil),
          })
      : undefined;

  const remind = () => {
    startTransition(async () => {
      // A lost connection rejects the call instead of answering.
      const result = await remindUnpaid({ requestId, gameId }).catch(
        () => undefined,
      );
      if (result?.ok !== true) {
        toast.error(tAll(result?.messageKey ?? "errors.general"));
        if (result?.error === "already_reminded_today") {
          router.refresh();
        }
        return;
      }
      setRequestId(crypto.randomUUID());
      const { count, sendAfter } = result.data;
      toast.success(
        Date.parse(sendAfter) > Date.now()
          ? t("sentHeld", { count, time: time(sendAfter) })
          : t("sent", { count }),
      );
      router.refresh();
    });
  };

  return (
    <div className="flex flex-col items-start gap-2 md:max-w-xs md:items-end md:text-right">
      <Button
        type="button"
        variant="secondary"
        disabled={!state.canRemind || pending}
        // Stays reachable when off, so the keyboard keeps its place and the
        // reason below is still read out.
        focusableWhenDisabled
        className="data-disabled:pointer-events-none data-disabled:opacity-50"
        aria-busy={pending}
        data-loading={pending ? "" : undefined}
        aria-describedby={statusId}
        onClick={remind}
      >
        <BellRingIcon aria-hidden="true" />
        {pending ? t("sending") : t("button")}
      </Button>
      <p id={statusId} role="status" className="text-text-muted type-small">
        {status === undefined ? t("help") : `${status} ${t("again")}`}
      </p>
    </div>
  );
}
