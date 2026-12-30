"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import type { ActionResult } from "@/lib/errors";
import { useMediaQuery } from "@/lib/use-media-query";
import { undoActivity, type ActivityUndone } from "../actions";
import type { ActivityEntry } from "../queries";
import { MAX_REASON } from "../schemas";

/** The refusals that read better with the spot or the name in them (AC-10). */
const REFUSED = [
  "spot_taken",
  "spot_not_found",
  "already_booked",
  "member_blocked",
  "not_a_member",
  "game_not_open",
  "game_ended",
] as const;

type Refused = (typeof REFUSED)[number];

function isRefused(value: string): value is Refused {
  return REFUSED.some((name) => name === value);
}

/** What a refusal sentence may name: the spot the undo wanted, and the player. */
export type UndoContext = {
  readonly slotNo: number;
  readonly name: string;
};

/** The spot and player an undo of this row would put back, when it has one. Pure. */
export function undoContextOf(entry: ActivityEntry): UndoContext | undefined {
  const change = entry.change;
  const name = entry.people[0]?.name;
  if (name === undefined || change === undefined) {
    return undefined;
  }
  switch (change.action) {
    case "booking_ended":
      return change.slotNo === undefined
        ? undefined
        : { slotNo: change.slotNo, name };
    case "booking_moved":
      return { slotNo: change.fromSlot, name };
    case "booking_placed":
    case "booking_swapped":
    case "game_created":
    case "game_updated":
    case "game_cancelled":
    case "series_stopped":
    case "game_opened":
    case "field_added":
    case "role_changed":
    case "powers_changed":
    case "phone_moved":
    case "people_merged":
    case "merge_undone":
    case "member_joined":
    case "charge_added":
    case "charge_reversed":
    case "payment_recorded":
    case "payment_reversed":
    case "proof_sent":
    case "proof_withdrawn":
    case "proof_approved":
    case "proof_rejected":
    case "payment_settings_changed":
    case "cash_recorded":
    case "cash_handed_over":
    case "booking_expired":
    case "block_exempt_changed":
    case "statement_imported":
    case "undo":
      return undefined;
  }
}

/**
 * The plain sentence for an undo that did not save (AC-10): a refusal named
 * with the spot and the player when they are known, else the error's own
 * message.
 */
export function useUndoRefusal(): (
  result: ActionResult<ActivityUndone> | undefined,
  context: UndoContext | undefined,
) => string {
  const t = useTranslations();
  return (result, context) => {
    if (result === undefined || result.ok) {
      return t("errors.general");
    }
    if (isRefused(result.error) && context !== undefined) {
      return t(`activity.refused.${result.error}`, {
        slot: context.slotNo,
        name: context.name,
      });
    }
    return t(result.messageKey);
  };
}

type UndoConfirmProps = {
  readonly entry: ActivityEntry;
  /** The row's sentence, shown in the confirm. */
  readonly sentence: string;
  readonly onClose: () => void;
  /** Called with the message to announce, after a save or a refusal. */
  readonly onSettled: (message: string) => void;
};

/**
 * "Undo this?" (spec 0007, AC-12): an alert dialog from 768 wide, a bottom
 * drawer under it, with a reason field (required for money). Mount it only
 * while open, keyed by the row, so each confirm gets a fresh request id that
 * Retry reuses. A refusal stays in the confirm as a plain sentence.
 */
export function UndoConfirm({
  entry,
  sentence,
  onClose,
  onSettled,
}: UndoConfirmProps) {
  const t = useTranslations("activity");
  const router = useRouter();
  const refusal = useUndoRefusal();
  const wide = useMediaQuery("(min-width: 768px)");
  const reasonId = useId();
  const errorId = useId();
  const safeRef = useRef<HTMLButtonElement>(null);
  const [requestId] = useState(() => crypto.randomUUID());
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, startTransition] = useTransition();

  const confirm = () => {
    const trimmed = reason.trim();
    if (entry.needsReason && trimmed === "") {
      setError(t("confirm.reasonRequired"));
      return;
    }
    setError(undefined);
    startTransition(async () => {
      const result = await undoActivity({
        requestId,
        activityId: entry.id,
        reason: trimmed === "" ? undefined : trimmed,
      }).catch(() => undefined);
      if (result?.ok === true) {
        toast.success(t("confirm.done"));
        onSettled(t("confirm.done"));
        onClose();
        return;
      }
      const message = refusal(result, undoContextOf(entry));
      setError(message);
      onSettled(message);
      router.refresh();
    });
  };

  const field = (
    <div className="flex flex-col gap-2">
      <label htmlFor={reasonId} className="type-label">
        {entry.needsReason ? t("confirm.reason") : t("confirm.reasonOptional")}
      </label>
      <Input
        id={reasonId}
        value={reason}
        maxLength={MAX_REASON}
        required={entry.needsReason}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={error === undefined ? undefined : errorId}
        disabled={busy}
        onChange={(event) => setReason(event.target.value)}
      />
      {error === undefined ? undefined : (
        <p id={errorId} role="alert" className="text-danger">
          {error}
        </p>
      )}
    </div>
  );

  const onOpenChange = (open: boolean) => {
    if (!open && !busy) {
      onClose();
    }
  };

  if (wide) {
    return (
      <AlertDialog open onOpenChange={onOpenChange}>
        <AlertDialogContent initialFocus={safeRef}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("confirm.title")}</AlertDialogTitle>
            <AlertDialogDescription>{sentence}</AlertDialogDescription>
          </AlertDialogHeader>
          {field}
          <AlertDialogFooter>
            <AlertDialogCancel ref={safeRef} disabled={busy}>
              {t("confirm.keep")}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="danger"
              loading={busy}
              onClick={confirm}
            >
              {t("confirm.undo")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }

  return (
    <Drawer open onOpenChange={onOpenChange} showSwipeHandle>
      <DrawerContent initialFocus={safeRef}>
        <DrawerHeader>
          <DrawerTitle>{t("confirm.title")}</DrawerTitle>
          <DrawerDescription>{sentence}</DrawerDescription>
        </DrawerHeader>
        <div className="px-4">{field}</div>
        <DrawerFooter>
          <Button
            type="button"
            variant="secondary"
            ref={safeRef}
            disabled={busy}
            onClick={onClose}
          >
            {t("confirm.keep")}
          </Button>
          <Button
            type="button"
            variant="danger"
            loading={busy}
            onClick={confirm}
          >
            {t("confirm.undo")}
          </Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}
