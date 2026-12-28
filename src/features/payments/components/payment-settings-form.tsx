"use client";

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ImageIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { savePaymentSettings } from "../actions";
import {
  isAccountNumber,
  MAX_PAYEE_NAMES,
  PAY_BLOCK_DAYS,
  PAY_DUE_DAYS,
} from "../schemas";
import {
  preparePicture,
  uploadPicture,
  type PreparedPicture,
} from "./prepare-picture";

/** The club's payment settings as the form starts. */
export type PaymentSettings = {
  readonly payeeNames: readonly string[];
  readonly bankName: string;
  readonly bankAccountNo: string;
  readonly bankAccountHolder: string;
  /** A 5 minute link to the current QR, when one is set. */
  readonly qrUrl: string | undefined;
  /** "Payment due after" in days (AC-36). */
  readonly payDueDays: number;
  /** "Booking blocked after" in days (AC-36). */
  readonly payBlockDays: number;
};

type Errors = {
  readonly payees?: string;
  readonly account?: string;
  readonly qr?: string;
  readonly days?: string;
  readonly form?: string;
};

/** A whole number typed in a days box, or NaN. Pure. */
function daysOf(text: string): number {
  return /^\d{1,2}$/.test(text.trim()) ? Number(text.trim()) : Number.NaN;
}

/**
 * Payment settings (spec 0008, AC-21), owner only: the club QR (upload a
 * new one or remove it), the payee names receipts may show, and the bank
 * details the transfer tab shows. Every field is saved together.
 */
export function PaymentSettingsForm({
  initial,
}: {
  readonly initial: PaymentSettings;
}) {
  const t = useTranslations("payments.settings");
  const tAll = useTranslations();
  const router = useRouter();
  const ids = {
    bank: useId(),
    account: useId(),
    accountError: useId(),
    holder: useId(),
    payees: useId(),
    qr: useId(),
    remove: useId(),
    limits: useId(),
    due: useId(),
    block: useId(),
    daysError: useId(),
  };
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [payees, setPayees] = useState<readonly string[]>(
    initial.payeeNames.length === 0 ? [""] : initial.payeeNames,
  );
  const [bankName, setBankName] = useState(initial.bankName);
  const [account, setAccount] = useState(initial.bankAccountNo);
  const [holder, setHolder] = useState(initial.bankAccountHolder);
  const [picture, setPicture] = useState<PreparedPicture | undefined>(
    undefined,
  );
  const [removeQr, setRemoveQr] = useState(false);
  const [dueText, setDueText] = useState(String(initial.payDueDays));
  const [blockText, setBlockText] = useState(String(initial.payBlockDays));
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const save = async () => {
    const names = payees
      .map((name) => name.trim())
      .filter((name) => name !== "");
    const due = daysOf(dueText);
    const block = daysOf(blockText);
    const daysOk =
      due >= PAY_DUE_DAYS.min &&
      due <= PAY_DUE_DAYS.max &&
      block > due &&
      block <= PAY_BLOCK_DAYS.max;
    const next: Errors = {
      days: daysOk
        ? undefined
        : t("daysInvalid", {
            dueMax: PAY_DUE_DAYS.max,
            blockMax: PAY_BLOCK_DAYS.max,
          }),
      payees: names.some((name) => name.length > 80)
        ? t("payeeTooLong")
        : undefined,
      account:
        account.trim() !== "" && !isAccountNumber(account.trim())
          ? t("accountInvalid")
          : undefined,
    };
    setErrors(next);
    if (
      next.payees !== undefined ||
      next.account !== undefined ||
      next.days !== undefined
    ) {
      return;
    }

    setBusy(true);
    const upload =
      picture === undefined || removeQr
        ? undefined
        : await uploadPicture(picture, "club_qr");
    if (upload !== undefined && !upload.ok) {
      setBusy(false);
      setErrors({ qr: t("qrUploadFailed") });
      return;
    }
    const result = await savePaymentSettings({
      requestId,
      payeeNames: names,
      bankName,
      bankAccountNo: account,
      bankAccountHolder: holder,
      qrPendingUploadId:
        upload?.ok === true ? upload.pendingUploadId : undefined,
      removeQr,
      payDueDays: due,
      payBlockDays: block,
    });
    setBusy(false);
    if (!result.ok) {
      setErrors({ form: tAll(result.messageKey) });
      return;
    }
    toast.success(t("saved"));
    setRequestId(crypto.randomUUID());
    setPicture(undefined);
    setRemoveQr(false);
    router.refresh();
  };

  return (
    <form
      className="flex max-w-xl flex-col gap-8"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <section aria-labelledby={ids.qr} className="flex flex-col gap-3">
        <h2 id={ids.qr} className="type-h2">
          {t("qrTitle")}
        </h2>
        <p className="text-text-muted type-small">{t("qrHelp")}</p>
        {picture !== undefined ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={picture.previewUrl}
            alt={t("qrNewAlt")}
            className="w-full max-w-60 rounded-md bg-text p-2"
          />
        ) : initial.qrUrl !== undefined && !removeQr ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={initial.qrUrl}
            alt={t("qrAlt")}
            className="w-full max-w-60 rounded-md bg-text p-2"
          />
        ) : (
          <p>{t("qrNone")}</p>
        )}
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file === undefined) {
              return;
            }
            const prepared = await preparePicture(file);
            setErrors((current) => ({
              ...current,
              qr: prepared === undefined ? t("qrCannotOpen") : undefined,
            }));
            setPicture(prepared);
            if (prepared !== undefined) {
              setRemoveQr(false);
            }
          }}
        />
        <div className="flex flex-wrap items-center gap-4">
          <Button
            type="button"
            variant="secondary"
            onClick={() => fileInput.current?.click()}
          >
            <ImageIcon aria-hidden="true" />
            {initial.qrUrl === undefined && picture === undefined
              ? t("qrAdd")
              : t("qrReplace")}
          </Button>
          {initial.qrUrl === undefined ? undefined : (
            <label
              htmlFor={ids.remove}
              className="flex min-h-11 items-center gap-3"
            >
              <Switch
                id={ids.remove}
                checked={removeQr}
                onCheckedChange={(checked) => {
                  setRemoveQr(checked);
                  if (checked) {
                    setPicture(undefined);
                  }
                }}
              />
              {t("qrRemove")}
            </label>
          )}
        </div>
        {errors.qr === undefined ? undefined : (
          <p className="text-danger type-small">{errors.qr}</p>
        )}
      </section>

      <section aria-labelledby={ids.payees} className="flex flex-col gap-3">
        <h2 id={ids.payees} className="type-h2">
          {t("payeesTitle")}
        </h2>
        <p className="text-text-muted type-small">{t("payeesHelp")}</p>
        <ul className="flex flex-col gap-2">
          {payees.map((name, index) => (
            <li key={index} className="flex items-center gap-2">
              <Input
                aria-label={t("payeeLabel", { n: index + 1 })}
                value={name}
                maxLength={80}
                onChange={(event) =>
                  setPayees((current) =>
                    current.map((item, at) =>
                      at === index ? event.target.value : item,
                    ),
                  )
                }
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("payeeRemove", { n: index + 1 })}
                onClick={() =>
                  setPayees((current) =>
                    current.filter((_, at) => at !== index),
                  )
                }
              >
                <Trash2Icon aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
        {payees.length < MAX_PAYEE_NAMES ? (
          <Button
            type="button"
            variant="secondary"
            className="self-start"
            onClick={() => setPayees((current) => [...current, ""])}
          >
            <PlusIcon aria-hidden="true" />
            {t("payeeAdd")}
          </Button>
        ) : undefined}
        {errors.payees === undefined ? undefined : (
          <p className="text-danger type-small">{errors.payees}</p>
        )}
      </section>

      <section className="flex flex-col gap-4" aria-labelledby="bank-title">
        <h2 id="bank-title" className="type-h2">
          {t("bankTitle")}
        </h2>
        <div className="flex flex-col gap-2">
          <label htmlFor={ids.bank} className="type-label">
            {t("bankName")}
          </label>
          <Input
            id={ids.bank}
            value={bankName}
            maxLength={80}
            onChange={(event) => setBankName(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor={ids.account} className="type-label">
            {t("accountNo")}
          </label>
          <Input
            id={ids.account}
            value={account}
            inputMode="numeric"
            maxLength={40}
            aria-invalid={errors.account !== undefined}
            aria-describedby={
              errors.account === undefined ? undefined : ids.accountError
            }
            onChange={(event) => setAccount(event.target.value)}
            className="tabular-nums"
          />
          {errors.account === undefined ? (
            <p className="text-text-muted type-small">{t("accountHelp")}</p>
          ) : (
            <p id={ids.accountError} className="text-danger type-small">
              {errors.account}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor={ids.holder} className="type-label">
            {t("holder")}
          </label>
          <Input
            id={ids.holder}
            value={holder}
            maxLength={80}
            onChange={(event) => setHolder(event.target.value)}
          />
        </div>
      </section>

      <section aria-labelledby={ids.limits} className="flex flex-col gap-4">
        <h2 id={ids.limits} className="type-h2">
          {t("limitsTitle")}
        </h2>
        <p className="text-text-muted type-small">{t("limitsHelp")}</p>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <label htmlFor={ids.due} className="type-label">
              {t("dueDays")}
            </label>
            <Input
              id={ids.due}
              type="number"
              inputMode="numeric"
              min={PAY_DUE_DAYS.min}
              max={PAY_DUE_DAYS.max}
              step={1}
              value={dueText}
              aria-invalid={errors.days !== undefined}
              aria-describedby={
                errors.days === undefined ? undefined : ids.daysError
              }
              onChange={(event) => setDueText(event.target.value)}
              className="max-w-40 tabular-nums"
            />
          </div>
          <div className="flex flex-col gap-2">
            <label htmlFor={ids.block} className="type-label">
              {t("blockDays")}
            </label>
            <Input
              id={ids.block}
              type="number"
              inputMode="numeric"
              min={1}
              max={PAY_BLOCK_DAYS.max}
              step={1}
              value={blockText}
              aria-invalid={errors.days !== undefined}
              aria-describedby={
                errors.days === undefined ? undefined : ids.daysError
              }
              onChange={(event) => setBlockText(event.target.value)}
              className="max-w-40 tabular-nums"
            />
          </div>
        </div>
        {errors.days === undefined ? undefined : (
          <p id={ids.daysError} className="text-danger type-small">
            {errors.days}
          </p>
        )}
      </section>

      {errors.form === undefined ? undefined : (
        <p role="alert" className="text-danger">
          {errors.form}
        </p>
      )}
      <Button
        type="submit"
        className="self-start"
        data-loading={busy ? "" : undefined}
        aria-busy={busy}
      >
        {busy ? t("saving") : t("save")}
      </Button>
    </form>
  );
}
