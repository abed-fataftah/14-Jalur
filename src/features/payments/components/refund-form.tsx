"use client";

import { useEffect, useId, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatMoney, ringgitToSen, senToRinggitText } from "@/lib/money";
import { loadCashReceivers, recordRefund } from "../actions";
import type { CashReceiver } from "../queries";
import { MAX_REFUND_NOTE, type RefundMethod } from "../schemas";

type RefundFormProps = {
  readonly payerPersonId: string;
  readonly payerName: string;
  /** Real money they can get back, the amount the field opens with. */
  readonly refundableSen: number;
  /** Whether grant credit sits beside it, which is never paid out. */
  readonly hasGrant: boolean;
  /** The methods the viewer may use; at least one is true. */
  readonly methods: { readonly transfer: boolean; readonly cash: boolean };
  readonly currency: string;
  /** Called with the sentence to announce once the refund is saved. */
  readonly onSaved: (message: string) => void;
};

type Receivers =
  | { readonly kind: "none" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly list: readonly CashReceiver[] }
  | { readonly kind: "failed"; readonly message: string };

/**
 * The refund entry (spec 0011, AC-22, AC-23): the method, the amount (it
 * starts at everything refundable and can not go above it), for cash who
 * handed it over, and an optional note. The request id is made when the
 * form opens, so a retry never records the refund twice.
 */
export function RefundForm({
  payerPersonId,
  payerName,
  refundableSen,
  hasGrant,
  methods,
  currency,
  onSaved,
}: RefundFormProps) {
  const t = useTranslations("payments.refund");
  const tAll = useTranslations();
  const locale = useLocale();
  const ids = {
    amount: useId(),
    amountError: useId(),
    method: useId(),
    paidBy: useId(),
    note: useId(),
  };
  const money = (sen: number) => formatMoney(sen, currency, locale);

  const [requestId] = useState(() => crypto.randomUUID());
  const [method, setMethod] = useState<RefundMethod>(
    methods.transfer ? "transfer" : "cash",
  );
  const [amount, setAmount] = useState(senToRinggitText(refundableSen));
  const [amountError, setAmountError] = useState<string | undefined>(undefined);
  const [note, setNote] = useState("");
  // Who may hand over cash is loaded once, when cash is a method at all.
  const [receivers, setReceivers] = useState<Receivers>(
    methods.cash ? { kind: "loading" } : { kind: "none" },
  );
  const [paidBy, setPaidBy] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | undefined>(undefined);

  const loadsReceivers = methods.cash;
  useEffect(() => {
    if (!loadsReceivers) {
      return;
    }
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
  }, [loadsReceivers, tAll]);

  const save = async () => {
    const parsed = ringgitToSen(amount);
    if (!parsed.ok || parsed.sen < 1 || parsed.sen > refundableSen) {
      setAmountError(t("amountInvalid", { max: money(refundableSen) }));
      return;
    }
    setAmountError(undefined);
    setRefusal(undefined);
    setBusy(true);
    const result = await recordRefund({
      requestId,
      payerPersonId,
      method,
      amountSen: parsed.sen,
      paidByPersonId: method === "cash" ? paidBy : undefined,
      note,
    });
    setBusy(false);
    if (!result.ok) {
      setRefusal(tAll(result.messageKey));
      return;
    }
    const values = { amount: money(parsed.sen), name: payerName };
    onSaved(
      result.data.creditSen > 0
        ? t("savedCredit", { ...values, credit: money(result.data.creditSen) })
        : t("saved", values),
    );
  };

  const choices =
    method === "cash" && receivers.kind === "ready" && receivers.list.length > 1
      ? receivers.list
      : undefined;

  return (
    <div className="flex flex-col gap-4">
      <p>
        {t("canGet", { name: payerName, amount: money(refundableSen) })}
        {hasGrant ? (
          <span className="block text-text-muted type-small">
            {t("grantNote")}
          </span>
        ) : undefined}
      </p>

      {methods.transfer && methods.cash ? (
        <fieldset className="flex flex-col gap-1" disabled={busy}>
          <legend className="type-label">{t("method")}</legend>
          {(["transfer", "cash"] as const).map((item) => (
            <label key={item} className="flex min-h-11 items-center gap-3">
              <input
                type="radio"
                name={`method-${ids.method}`}
                value={item}
                checked={method === item}
                onChange={() => setMethod(item)}
                className="size-5 accent-highlight"
              />
              {t(item)}
            </label>
          ))}
        </fieldset>
      ) : undefined}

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

      {method === "cash" && receivers.kind === "failed" ? (
        <p role="alert" className="text-danger">
          {receivers.message}
        </p>
      ) : choices === undefined ? undefined : (
        <fieldset className="flex flex-col gap-1" disabled={busy}>
          <legend id={ids.paidBy} className="type-label">
            {t("paidBy")}
          </legend>
          {choices.map((item) => (
            <label
              key={item.personId}
              className="flex min-h-11 items-center gap-3"
            >
              <input
                type="radio"
                name={`paid-by-${ids.paidBy}`}
                value={item.personId}
                checked={
                  paidBy === undefined ? item.isSelf : paidBy === item.personId
                }
                onChange={() =>
                  setPaidBy(item.isSelf ? undefined : item.personId)
                }
                className="size-5 accent-highlight"
              />
              {item.isSelf ? t("me", { name: item.name }) : item.name}
            </label>
          ))}
        </fieldset>
      )}

      <div className="flex flex-col gap-2">
        <label htmlFor={ids.note} className="type-label">
          {t("note")}
        </label>
        <Input
          id={ids.note}
          value={note}
          maxLength={MAX_REFUND_NOTE}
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
        disabled={method === "cash" && receivers.kind === "failed"}
        data-loading={busy ? "" : undefined}
        aria-busy={busy}
        onClick={() => void save()}
      >
        {busy ? t("saving") : t("save")}
      </Button>
    </div>
  );
}
