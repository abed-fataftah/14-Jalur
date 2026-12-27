"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { BanknoteIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import { CashForm } from "./cash-form";

type CashButtonProps = {
  readonly payerPersonId: string;
  readonly payerName: string;
  /** Set on the board: the cash covers this booking first (AC-23). */
  readonly bookingId?: string;
  readonly owedSen: number;
  readonly currency: string;
  /** "link" on board rows, "button" on the money view. */
  readonly look: "link" | "button";
};

/**
 * "Paid cash" (spec 0008, AC-23, AC-24): opens the cash entry in a sheet.
 * Without a booking it records cash toward the payer's balance. The form
 * mounts fresh each time the sheet opens, with a new request id.
 */
export function CashButton({
  payerPersonId,
  payerName,
  bookingId,
  owedSen,
  currency,
  look,
}: CashButtonProps) {
  const t = useTranslations("payments.cash");
  const router = useRouter();
  const [open, setOpen] = useState(false);

  return (
    <>
      {look === "link" ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex min-h-11 items-center gap-2 underline underline-offset-4 hover:text-highlight"
        >
          <BanknoteIcon aria-hidden="true" className="size-4" />
          {t("buttonFor", { name: payerName })}
        </button>
      ) : (
        <Button
          type="button"
          variant="secondary"
          className="self-start"
          onClick={() => setOpen(true)}
        >
          <BanknoteIcon aria-hidden="true" />
          {t("button")}
        </Button>
      )}
      <ResponsiveSheet
        open={open}
        onOpenChange={setOpen}
        title={t("title", { name: payerName })}
      >
        {open ? (
          <CashForm
            payerPersonId={payerPersonId}
            payerName={payerName}
            bookingId={bookingId}
            owedSen={owedSen}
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
