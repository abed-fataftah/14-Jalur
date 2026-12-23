"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
} from "@/components/ui/input-otp";
import { maskedPhone } from "@/lib/phone";
import { formatWait, secondsLeft } from "../wait";
import { ErrorLine, type ShownError } from "./shown-error";
import { StepHeading } from "./step-heading";

const SLOTS = [0, 1, 2, 3, 4, 5] as const;
const LINK =
  "inline-flex min-h-11 items-center text-highlight underline-offset-4 type-label hover:underline disabled:pointer-events-none disabled:opacity-50";

type CodeStepProps = {
  readonly phone: string;
  readonly channel: "whatsapp" | "sms";
  readonly code: string;
  readonly onCode: (code: string) => void;
  readonly onVerify: () => void;
  readonly onResend: (channel: "whatsapp" | "sms") => void;
  readonly onChangeNumber: () => void;
  /** When a new code may be asked for, in ms since the epoch. */
  readonly resendAt: number;
  readonly verifying: boolean;
  readonly sending: boolean;
  /** Verify stays off while a too many tries wait runs. */
  readonly locked: boolean;
  readonly error: ShownError | undefined;
  readonly takeFocus: boolean;
  readonly captcha: React.ReactNode;
};

/** Step 2: the six digit code. Typing the sixth digit submits. */
export function CodeStep({
  phone,
  channel,
  code,
  onCode,
  onVerify,
  onResend,
  onChangeNumber,
  resendAt,
  verifying,
  sending,
  locked,
  error,
  takeFocus,
  captcha,
}: CodeStepProps) {
  const t = useTranslations("signIn");
  const ids = { error: useId(), ended: useId() };
  const [left, setLeft] = useState(() => secondsLeft(resendAt, Date.now()));

  // Ticks four times a second so a new code's wait shows at once.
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

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onVerify();
  };

  const shown = maskedPhone(phone);

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-4">
      <StepHeading takeFocus={takeFocus}>{t("code.title")}</StepHeading>
      <p className="text-text-muted">
        {channel === "whatsapp"
          ? t("code.sent", { phone: shown })
          : t("code.sentSms", { phone: shown })}{" "}
        <button
          type="button"
          className={LINK}
          onClick={onChangeNumber}
          disabled={verifying}
        >
          {t("code.change")}
        </button>
      </p>

      <div className="flex flex-col gap-2">
        <InputOTP
          maxLength={6}
          value={code}
          onChange={onCode}
          onComplete={() => onVerify()}
          inputMode="numeric"
          pattern="^[0-9]*$"
          autoComplete="one-time-code"
          disabled={verifying || locked}
          aria-label={t("code.label")}
          aria-invalid={error !== undefined || undefined}
          aria-describedby={error === undefined ? undefined : ids.error}
          containerClassName="max-w-none"
        >
          <InputOTPGroup className="gap-1.5 min-[360px]:gap-2">
            {SLOTS.map((index) => (
              <InputOTPSlot
                key={index}
                index={index}
                className={error === undefined ? undefined : "border-danger"}
              />
            ))}
          </InputOTPGroup>
        </InputOTP>
        <ErrorLine id={ids.error} error={error} />
      </div>

      <Button
        type="submit"
        className="w-full"
        loading={verifying}
        disabled={code.length !== 6 || locked}
      >
        {t("code.verify")}
      </Button>

      <div className="flex flex-col items-start gap-1">
        {left > 0 ? (
          <p className="inline-flex min-h-11 items-center text-text-muted type-label">
            {t("code.wait", { time: formatWait(left) })}
          </p>
        ) : (
          <button
            type="button"
            className={LINK}
            disabled={sending || verifying}
            onClick={() => onResend(channel)}
          >
            {t("code.resend")}
          </button>
        )}
        {channel === "whatsapp" ? (
          <button
            type="button"
            className={LINK}
            disabled={sending || verifying}
            onClick={() => onResend("sms")}
          >
            {t("code.sms")}
          </button>
        ) : undefined}
        {/* Announced once, when the wait ends, never every second. */}
        <p id={ids.ended} aria-live="polite" className="sr-only">
          {left === 0 ? t("code.canSendAgain") : ""}
        </p>
      </div>

      {captcha}
    </form>
  );
}
