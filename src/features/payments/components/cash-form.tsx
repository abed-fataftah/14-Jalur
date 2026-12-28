"use client";

import { useEffect, useId, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  formatMoney,
  MAX_PRICE_SEN,
  ringgitToSen,
  senToRinggitText,
} from "@/lib/money";
import { loadCashReceivers, recordCash, type CashRecorded } from "../actions";
import type { CashReceiver } from "../queries";

type CashFormProps = {
  readonly payerPersonId: string;
  readonly payerName: string;
  /** Set on the board: the cash covers this booking first (AC-23). */
  readonly bookingId?: string;
  /** Set in the queue: the cash covers the receipt and closes it (AC-24). */
  readonly proofId?: string;
  /** What is owed now, the amount the field opens with; 0 leaves it empty. */
  readonly owedSen: number;
  readonly currency: string;
  /** Called with the sentence to announce once the cash is saved. */
  readonly onSaved: (message: string) => void;
  /** Called with a refusal that means the screen is stale (proof_changed). */
  readonly onStale?: () => void;
};

type Receivers =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly list: readonly CashReceiver[] }
  | { readonly kind: "failed"; readonly message: string };

/**
 * The cash entry (spec 0008, AC-23 to AC-25): the amount received, prefilled
 * to what is owed, and for the owner who has the cash. A helper only ever
 * names themselves, so they see no choice. The request id is made when the
 * form opens, so a retry never records the cash twice.
 */
export function CashForm({
  payerPersonId,
  payerName,
  bookingId,
  proofId,
  owedSen,
  currency,
  onSaved,
  onStale,
}: CashFormProps) {
  const t = useTranslations("payments.cash");
  const tAll = useTranslations();
  const locale = useLocale();
  const ids = { amount: useId(), amountError: useId(), receivers: useId() };
  const money = (sen: number) => formatMoney(sen, currency, locale);

  const [requestId] = useState(() => crypto.randomUUID());
  const [amount, setAmount] = useState(
    owedSen > 0 ? senToRinggitText(owedSen) : "",
  );
  const [amountError, setAmountError] = useState<string | undefined>(undefined);
  const [receivers, setReceivers] = useState<Receivers>({ kind: "loading" });
  const [receiver, setReceiver] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | undefined>(undefined);

  useEffect(() => {
    let live = true;
    void loadCashReceivers().then((result) => {
      if (!live) {
        return;
      }
      setReceivers(
        result.ok
          ? { kind: "ready", list: result.data }
          : { kind: "failed", message: tAll(result.messageKey) },
      );
    });
    return () => {
      live = false;
    };
  }, [tAll]);

  const sentence = (result: CashRecorded, sen: number): string => {
    const values = {
      amount: money(sen),
      name: result.payerName ?? payerName,
      holder: result.receivedByName ?? "",
    };
    return result.creditSen > 0
      ? t("savedCredit", { ...values, credit: money(result.creditSen) })
      : t("saved", values);
  };

  const save = async () => {
    const parsed = ringgitToSen(amount);
    if (!parsed.ok || parsed.sen < 1 || parsed.sen > MAX_PRICE_SEN) {
      setAmountError(t("amountInvalid"));
      return;
    }
    setAmountError(undefined);
    setRefusal(undefined);
    setBusy(true);
    const result = await recordCash({
      requestId,
      payerPersonId,
      amountSen: parsed.sen,
      bookingId,
      proofId,
      receivedByPersonId: receiver,
    });
    setBusy(false);
    if (!result.ok) {
      setRefusal(
        result.error === "proof_changed"
          ? t("changed")
          : tAll(result.messageKey),
      );
      if (result.error === "proof_changed") {
        onStale?.();
      }
      return;
    }
    onSaved(sentence(result.data, parsed.sen));
  };

  const choices =
    receivers.kind === "ready" && receivers.list.length > 1
      ? receivers.list
      : undefined;

  return (
    <div className="flex flex-col gap-4">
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

      {receivers.kind === "failed" ? (
        <p role="alert" className="text-danger">
          {receivers.message}
        </p>
      ) : choices === undefined ? undefined : (
        <fieldset className="flex flex-col gap-1" disabled={busy}>
          <legend id={ids.receivers} className="type-label">
            {t("receivedBy")}
          </legend>
          {choices.map((item) => (
            <label
              key={item.personId}
              className="flex min-h-11 items-center gap-3"
            >
              <input
                type="radio"
                name={`receiver-${ids.receivers}`}
                value={item.personId}
                checked={
                  receiver === undefined
                    ? item.isSelf
                    : receiver === item.personId
                }
                onChange={() =>
                  setReceiver(item.isSelf ? undefined : item.personId)
                }
                className="size-5 accent-highlight"
              />
              {item.isSelf ? t("me", { name: item.name }) : item.name}
            </label>
          ))}
        </fieldset>
      )}

      {refusal === undefined ? undefined : (
        <p role="alert" className="text-danger">
          {refusal}
        </p>
      )}

      <Button
        type="button"
        className="self-start"
        disabled={receivers.kind === "failed"}
        data-loading={busy ? "" : undefined}
        aria-busy={busy}
        onClick={() => void save()}
      >
        {busy ? t("saving") : t("save")}
      </Button>
    </div>
  );
}
