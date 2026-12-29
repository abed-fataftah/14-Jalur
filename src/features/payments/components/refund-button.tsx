"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Undo2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import { RefundForm } from "./refund-form";

type RefundButtonProps = {
  readonly payerPersonId: string;
  readonly payerName: string;
  readonly refundableSen: number;
  readonly hasGrant: boolean;
  readonly methods: { readonly transfer: boolean; readonly cash: boolean };
  readonly currency: string;
};

/**
 * "Refund" beside "Paid cash" (spec 0011, AC-22): opens the refund entry in
 * a sheet. The form mounts fresh each time the sheet opens, with a new
 * request id.
 */
export function RefundButton({
  payerPersonId,
  payerName,
  refundableSen,
  hasGrant,
  methods,
  currency,
}: RefundButtonProps) {
  const t = useTranslations("payments.refund");
  const router = useRouter();
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        className="self-start"
        onClick={() => setOpen(true)}
      >
        <Undo2Icon aria-hidden="true" />
        {t("button")}
      </Button>
      <ResponsiveSheet
        open={open}
        onOpenChange={setOpen}
        title={t("title", { name: payerName })}
      >
        {open ? (
          <RefundForm
            payerPersonId={payerPersonId}
            payerName={payerName}
            refundableSen={refundableSen}
            hasGrant={hasGrant}
            methods={methods}
            currency={currency}
            onSaved={(message) => {
              toast.success(message);
              setOpen(false);
              router.refresh();
            }}
          />
        ) : undefined}
      </ResponsiveSheet>
    </>
  );
}
