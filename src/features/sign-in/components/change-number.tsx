"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
} from "@/components/ui/input-otp";
import type { ActionResult } from "@/lib/errors";
import { ERROR_MESSAGE_KEYS } from "@/lib/errors";
import { maskedPhone, parseMobile } from "@/lib/phone";
import { confirmPhoneChange, startPhoneChange } from "../actions";
import { formatWait, RESEND_SECONDS, secondsLeft } from "../wait";
import { firstCountry, PhoneFields } from "./phone-fields";
import { ErrorLine, type ShownError } from "./shown-error";

const SLOTS = [0, 1, 2, 3, 4, 5] as const;
const LINK =
  "inline-flex min-h-11 items-center text-highlight underline-offset-4 type-label hover:underline disabled:pointer-events-none disabled:opacity-50";

type ChangeNumberProps = {
  readonly allowedCountries: readonly string[];
};

function shownFrom(result: ActionResult<unknown>): ShownError | undefined {
  if (result.ok) {
    return undefined;
  }
  const wait = result.detail === undefined ? undefined : Number(result.detail);
  return {
    key: result.messageKey,
    waitSeconds: wait !== undefined && Number.isFinite(wait) ? wait : undefined,
  };
}

/**
 * Me's "Change number" (spec 0004, AC-9): the code steps of sign in for the
 * new number, with no card step. A number held by another player is refused
 * before any code is sent.
 */
export function ChangeNumber({ allowedCountries }: ChangeNumberProps) {
  const t = useTranslations("me.phone");
  const tCode = useTranslations("signIn.code");
  const router = useRouter();
  const ids = { title: useId(), codeError: useId() };
  const headingRef = useRef<HTMLHeadingElement>(null);

  const [open, setOpen] = useState(false);
  const [country, setCountry] = useState(firstCountry(allowedCountries));
  const [nationalNumber, setNationalNumber] = useState("");
  const [sentTo, setSentTo] = useState<string>();
  const [resendAt, setResendAt] = useState(0);
  const [left, setLeft] = useState(0);
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ShownError>();

  useEffect(() => {
    if (open) {
      headingRef.current?.focus();
    }
  }, [open, sentTo]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const next = secondsLeft(resendAt, Date.now());
      setLeft(next);
      if (next === 0) {
        window.clearInterval(timer);
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [resendAt]);

  const close = () => {
    setOpen(false);
    setSentTo(undefined);
    setCode("");
    setError(undefined);
  };

  const send = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    const local = parseMobile(country, nationalNumber, allowedCountries);
    if (!local.ok) {
      setError({ key: ERROR_MESSAGE_KEYS[local.error] });
      return;
    }
    setPending(true);
    setError(undefined);
    const result = await startPhoneChange({ country, nationalNumber });
    setPending(false);
    if (!result.ok) {
      setError(shownFrom(result));
      return;
    }
    setSentTo(result.data.phone);
    setResendAt(Date.now() + RESEND_SECONDS * 1000);
    setCode("");
  };

  const verify = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (sentTo === undefined || code.length !== 6 || pending) {
      return;
    }
    setPending(true);
    setError(undefined);
    const result = await confirmPhoneChange({ phone: sentTo, code });
    setPending(false);
    if (!result.ok) {
      setError(shownFrom(result));
      setCode("");
      return;
    }
    toast.success(t("done"));
    close();
    router.refresh();
  };

  if (!open) {
    return (
      <button
        type="button"
        className={LINK}
        aria-label={t("changeLabel")}
        onClick={() => setOpen(true)}
      >
        {t("change")}
      </button>
    );
  }

  return (
    <section
      aria-labelledby={ids.title}
      className="flex w-full flex-col gap-4 rounded-lg border border-hairline bg-surface-1 p-5"
    >
      <h2
        id={ids.title}
        ref={headingRef}
        tabIndex={-1}
        className="outline-none type-h3"
      >
        {sentTo === undefined ? t("title") : tCode("title")}
      </h2>

      {sentTo === undefined ? (
        <form noValidate onSubmit={send} className="flex flex-col gap-4">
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
            <Button type="submit" loading={pending}>
              {t("send")}
            </Button>
            <Button type="button" variant="ghost" onClick={close}>
              {t("cancel")}
            </Button>
          </div>
        </form>
      ) : (
        <form noValidate onSubmit={verify} className="flex flex-col gap-4">
          <p className="text-text-muted">
            {tCode("sentSms", { phone: maskedPhone(sentTo) })}
          </p>
          <div className="flex flex-col gap-2">
            <InputOTP
              maxLength={6}
              value={code}
              onChange={setCode}
              onComplete={() => void verify()}
              inputMode="numeric"
              pattern="^[0-9]*$"
              autoComplete="one-time-code"
              disabled={pending}
              aria-label={tCode("label")}
              aria-invalid={error !== undefined || undefined}
              aria-describedby={error === undefined ? undefined : ids.codeError}
              containerClassName="max-w-[340px]"
            >
              <InputOTPGroup className="gap-1.5 min-[360px]:gap-2">
                {SLOTS.map((index) => (
                  <InputOTPSlot
                    key={index}
                    index={index}
                    className={
                      error === undefined ? undefined : "border-danger"
                    }
                  />
                ))}
              </InputOTPGroup>
            </InputOTP>
            <ErrorLine id={ids.codeError} error={error} />
          </div>
          <div className="flex flex-wrap gap-3">
            <Button
              type="submit"
              loading={pending}
              disabled={code.length !== 6}
            >
              {tCode("verify")}
            </Button>
            <Button type="button" variant="ghost" onClick={close}>
              {t("cancel")}
            </Button>
          </div>
          {left > 0 ? (
            <p className="text-text-muted type-label">
              {tCode("wait", { time: formatWait(left) })}
            </p>
          ) : (
            <button
              type="button"
              className={LINK}
              disabled={pending}
              onClick={() => void send()}
            >
              {tCode("resend")}
            </button>
          )}
        </form>
      )}
    </section>
  );
}
