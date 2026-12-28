"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { undoActivity } from "../actions";
import { useUndoRefusal, type UndoContext } from "./undo-confirm";

/** Shows a write's success toast, with Undo when the write recorded a change. */
export type QuickUndoToast = (
  message: string,
  activityId: string | undefined,
  context: UndoContext | undefined,
) => void;

/**
 * The quick undo (spec 0007, AC-12): the write's own success toast carries
 * an Undo action when the write recorded a change. Pressing it undoes at
 * once (no confirm, no reason: these are never money) with a fresh request
 * id, then says "Undone" or the refusal. The toast keeps the Toaster's
 * default time and pauses on hover; the record is the path that is always
 * there.
 */
export function useQuickUndo(): QuickUndoToast {
  const t = useTranslations("activity");
  const router = useRouter();
  const refusal = useUndoRefusal();

  return (message, activityId, context) => {
    if (activityId === undefined) {
      toast.success(message);
      return;
    }
    toast.success(message, {
      action: {
        label: t("undo"),
        onClick: () => {
          void undoActivity({
            requestId: crypto.randomUUID(),
            activityId,
          })
            .catch(() => undefined)
            .then((result) => {
              if (result?.ok === true) {
                toast.success(t("confirm.done"));
                return;
              }
              toast.error(refusal(result, context));
              router.refresh();
            });
        },
      },
    });
  };
}
