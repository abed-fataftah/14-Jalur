"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { HandCoinsIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import { formatMoney, ringgitToSen, senToRinggitText } from "@/lib/money";
import { recordHandover } from "../actions";
import { MAX_HANDOVER_NOTE } from "../schemas";

type HandoverButtonProps = {
  readonly fromPersonId: string;
  readonly fromName: string;
  readonly heldSen: number;
  readonly currency: string;
};

/**
 * "Received from {helper}" (spec 0008, AC-28): the owner records cash a
 * helper handed over, prefilled to all they hold. Postgres refuses more
 * than they hold.
 */
export function HandoverButton({
  fromPersonId,
  fromName,
  heldSen,
  currency,
}: HandoverButtonProps) {
  const t = useTranslations("payments.handover");
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        size="dense"
        onClick={() => setOpen(true)}
      >
        <HandCoinsIcon aria-hidden="true" />
        {t("button", { name: fromName })}
      </Button>
      <ResponsiveSheet
        open={open}
        onOpenChange={setOpen}
        title={t("title", { name: fromName })}
      >
        {open ? (
          <HandoverForm
            fromPersonId={fromPersonId}
            fromName={fromName}
            heldSen={heldSen}
            currency={currency}
            onSaved={() => setOpen(false)}
          />
        ) : undefined}
      </ResponsiveSheet>
    </>
  );
}

function HandoverForm({
  fromPersonId,
  fromName,
  heldSen,
  currency,
  onSaved,
}: HandoverButtonProps & { readonly onSaved: () => void }) {
  const t = useTranslations("payments.handover");
  const tAll = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const ids = { amount: useId(), amountError: useId(), note: useId() };
  const money = (sen: number) => formatMoney(sen, currency, locale);

  const [requestId] = useState(() => crypto.randomUUID());
  const [amount, setAmount] = useState(senToRinggitText(heldSen));
  const [note, setNote] = useState("");
  const [amountError, setAmountError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | undefined>(undefined);

  const save = async () => {
    const parsed = ringgitToSen(amount);
    if (!parsed.ok || parsed.sen < 1 || parsed.sen > heldSen) {
      setAmountError(t("amountInvalid", { held: money(heldSen) }));
      return;
    }
    setAmountError(undefined);
    setRefusal(undefined);
    setBusy(true);
    const result = await recordHandover({
      requestId,
      fromPersonId,
      amountSen: parsed.sen,
      note,
    });
    setBusy(false);
    if (!result.ok) {
      setRefusal(tAll(result.messageKey));
      return;
    }
    toast.success(t("saved", { amount: money(parsed.sen), name: fromName }));
    onSaved();
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="text-text-muted">
        {t("holds", { name: fromName, amount: money(heldSen) })}
      </p>
      <div className="flex flex-col gap-2">
        <label htmlFor={ids.amount} className="type-label">
          {t("amount")}
        </label>
        <Input
          id={ids.amount}
          inputMode="decimal"
          value={amount}
          disabled={busy}
          aria-invalid={amountError !== undefined}
          aria-describedby={
            amountError === undefined ? undefined : ids.amountError
          }
          onChange={(event) => setAmount(event.target.value)}
          className="max-w-40 tabular-nums"
        />
        {amountError === undefined ? undefined : (
          <p id={ids.amountError} className="text-danger type-small">
            {amountError}
          </p>
        )}
      </div>
      <div className="flex flex-col gap-2">
        <label htmlFor={ids.note} className="type-label">
          {t("note")}
        </label>
        <Input
          id={ids.note}
          value={note}
          maxLength={MAX_HANDOVER_NOTE}
          disabled={busy}
          onChange={(event) => setNote(event.target.value)}
        />
      </div>
      {refusal === undefined ? undefined : (
        <p role="alert" className="text-danger">
          {refusal}
        </p>
      )}
      <Button
        type="button"
        className="self-start"
        data-loading={busy ? "" : undefined}
        aria-busy={busy}
        onClick={() => void save()}
      >
        {busy ? t("saving") : t("save")}
      </Button>
    </div>
  );
}
