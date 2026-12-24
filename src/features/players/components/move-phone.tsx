"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  firstCountry,
  PhoneFields,
} from "@/features/sign-in/components/phone-fields";
import type { ShownError } from "@/features/sign-in/components/shown-error";
import { ERROR_MESSAGE_KEYS } from "@/lib/errors";
import { parseMobile } from "@/lib/phone";
import { movePhone } from "../actions";

type MovePhoneProps = {
  readonly memberId: string;
  readonly personId: string;
  readonly displayName: string;
  readonly oldLast4: string | undefined;
  readonly allowedCountries: readonly string[];
};

/**
 * The owner moves a player's account to a new number after a lost phone
 * (spec 0004, AC-10). A confirm step shows the name, the old last 4 digits
 * and the new number before anything changes.
 */
export function MovePhone({
  memberId,
  personId,
  displayName,
  oldLast4,
  allowedCountries,
}: MovePhoneProps) {
  const t = useTranslations("players.move");
  const tAll = useTranslations();
  const ids = { title: useId(), error: useId() };
  const headingRef = useRef<HTMLHeadingElement>(null);

  const [stage, setStage] = useState<"closed" | "number" | "confirm">("closed");
  const [country, setCountry] = useState(firstCountry(allowedCountries));
  const [nationalNumber, setNationalNumber] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ShownError>();

  useEffect(() => {
    if (stage !== "closed") {
      headingRef.current?.focus();
    }
  }, [stage]);

  const close = () => {
    setStage("closed");
    setError(undefined);
    setNationalNumber("");
  };

  const toConfirm = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const local = parseMobile(country, nationalNumber, allowedCountries);
    if (!local.ok) {
      setError({ key: ERROR_MESSAGE_KEYS[local.error] });
      return;
    }
    setError(undefined);
    setNewPhone(local.e164);
    setStage("confirm");
  };

  const confirm = async () => {
    setPending(true);
    setError(undefined);
    const result = await movePhone({
      requestId,
      memberId,
      personId,
      country,
      nationalNumber,
    });
    setPending(false);
    if (!result.ok) {
      setError({ key: result.messageKey });
      setStage("number");
      return;
    }
    toast.success(t("done", { name: displayName, last4: result.data.last4 }));
    setRequestId(crypto.randomUUID());
    close();
  };

  if (stage === "closed") {
    return (
      <Button
        type="button"
        variant="secondary"
        className="self-start"
        onClick={() => setStage("number")}
      >
        {t("open")}
      </Button>
    );
  }

  return (
    <section
      aria-labelledby={ids.title}
      className="flex max-w-xl flex-col gap-4 rounded-lg border border-hairline bg-surface-1 p-5"
    >
      <h2
        id={ids.title}
        ref={headingRef}
        tabIndex={-1}
        className="outline-none type-h3"
      >
        {stage === "number" ? t("title") : t("confirmTitle")}
      </h2>

      {stage === "number" ? (
        <form noValidate onSubmit={toConfirm} className="flex flex-col gap-4">
          <p className="text-text-muted">{t("body")}</p>
          <PhoneFields
            label={t("newNumber")}
            countries={allowedCountries}
            country={country}
            nationalNumber={nationalNumber}
            onCountry={setCountry}
            onNumber={setNationalNumber}
            locked={pending}
            error={error}
          />
          <div className="flex flex-wrap gap-3">
            <Button type="submit">{t("next")}</Button>
            <Button type="button" variant="ghost" onClick={close}>
              {t("cancel")}
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-col gap-4">
          <p>
            {oldLast4 === undefined
              ? t("confirmNoPhone", { name: displayName, phone: newPhone })
              : t("confirmBody", {
                  name: displayName,
                  old: oldLast4,
                  phone: newPhone,
                })}
          </p>
          <p
            id={ids.error}
            aria-live="polite"
            className="text-danger type-small"
          >
            {error === undefined ? "" : tAll(error.key)}
          </p>
          <div className="flex flex-wrap gap-3">
            <Button
              type="button"
              variant="danger"
              loading={pending}
              onClick={() => void confirm()}
            >
              {t("confirm")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={() => setStage("number")}
            >
              {t("back")}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
