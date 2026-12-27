"use client";

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { CheckCheckIcon } from "lucide-react";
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
import { formatMoney } from "@/lib/money";
import { approveMatches, type SkippedProof } from "../actions";
import type { ProofRow } from "../queries";

type ApproveAllProps = {
  readonly matches: readonly ProofRow[];
  /** What the readings add up to. */
  readonly totalSen: number;
  /** How many of them a bank statement line confirms. */
  readonly confirmed: number;
  readonly currency: string;
};

/**
 * "Approve all {count} · {total}" above Matches (spec 0008, AC-48). The
 * confirm names the count, the total and how many the bank confirmed. One
 * batch id is kept until a run succeeds, so Retry after a lost reply
 * approves nothing twice. Receipts left out are listed by name and reason.
 */
export function ApproveAll({
  matches,
  totalSen,
  confirmed,
  currency,
}: ApproveAllProps) {
  const t = useTranslations("payments.queue");
  const tAll = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const skippedId = useId();
  const safeRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [batchId, setBatchId] = useState(() => crypto.randomUUID());
  const [skipped, setSkipped] = useState<readonly SkippedProof[]>([]);
  const count = matches.length;
  const amount = formatMoney(totalSen, currency, locale);

  const run = async () => {
    setBusy(true);
    const result = await approveMatches({
      batchId,
      proofs: matches.map((row) => ({
        proofId: row.proofId,
        version: row.version,
      })),
    });
    setBusy(false);
    setOpen(false);
    if (!result.ok) {
      // The same batch id stays, so trying again is safe.
      toast.error(tAll(result.messageKey));
      return;
    }
    setBatchId(crypto.randomUUID());
    setSkipped(result.data.skipped);
    toast.success(
      result.data.approvedCount === 0
        ? t("approveAllNone")
        : t("approveAllDone", {
            count: result.data.approvedCount,
            amount: formatMoney(result.data.approvedSen, currency, locale),
          }),
    );
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-3">
      {count === 0 ? undefined : (
        <Button
          type="button"
          className="self-start"
          onClick={() => setOpen(true)}
        >
          <CheckCheckIcon aria-hidden="true" />
          {t("approveAll", { count, amount })}
        </Button>
      )}

      {skipped.length === 0 ? undefined : (
        <div
          role="status"
          aria-labelledby={skippedId}
          className="flex flex-col gap-1 rounded-md border border-warning p-3"
        >
          <h3 id={skippedId} className="type-label">
            {t("approveAllSkippedTitle")}
          </h3>
          <ul className="flex flex-col type-small">
            {skipped.map((item) => (
              <li key={item.proofId}>
                {t("approveAllSkipped", {
                  name: item.senderName,
                  reason: tAll(item.messageKey),
                })}
              </li>
            ))}
          </ul>
        </div>
      )}

      <AlertDialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
        <AlertDialogContent initialFocus={safeRef}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("approveAllTitle", { count })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("approveAllBody", { count, amount, confirmed })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel ref={safeRef} disabled={busy}>
              {t("approveAllSafe")}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="default"
              loading={busy}
              onClick={() => void run()}
            >
              {t("approveAllGo")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
