"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { withdrawProof } from "../actions";

type WithdrawButtonProps = {
  readonly proofId: string;
  readonly version: number;
};

/**
 * Withdraws a waiting receipt (spec 0008, AC-7). The request id is made
 * once, so pressing again after a lost reply withdraws once.
 */
export function WithdrawButton({ proofId, version }: WithdrawButtonProps) {
  const t = useTranslations("payments.money");
  const tAll = useTranslations();
  const router = useRouter();
  const [requestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);

  return (
    <Button
      type="button"
      variant="secondary"
      size="dense"
      data-loading={busy ? "" : undefined}
      aria-busy={busy}
      onClick={async () => {
        setBusy(true);
        const result = await withdrawProof({ requestId, proofId, version });
        setBusy(false);
        if (!result.ok) {
          toast.error(tAll(result.messageKey));
          router.refresh();
          return;
        }
        toast.success(t("withdrawn"));
        router.refresh();
      }}
    >
      {t("withdraw")}
    </Button>
  );
}
