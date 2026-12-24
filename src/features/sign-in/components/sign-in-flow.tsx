"use client";

import { useCallback, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { ArrowLeftIcon, XIcon } from "lucide-react";
import type { Position } from "@/lib/auth/roles";
import type { ActionResult } from "@/lib/errors";
import { ERROR_MESSAGE_KEYS } from "@/lib/errors";
import { HOME_COUNTRY, parseMobile } from "@/lib/phone";
import { trackEvent } from "@/lib/track";
import { createCard, sendCode, verifyCode } from "../actions";
import { RESEND_SECONDS } from "../wait";
import { CardStep } from "./card-step";
import { CodeStep } from "./code-step";
import { PhoneStep } from "./phone-step";
import type { ShownError } from "./shown-error";
import { Turnstile, type TurnstileHandle } from "./turnstile";

type Step = "phone" | "code" | "card";
type Channel = "whatsapp" | "sms";
type Pending = "send" | "verify" | "card" | undefined;

/** How long a send waits for the bot check before it gives up. */
const CAPTCHA_WAIT_SECONDS = 15;

type SignInFlowProps = {
  readonly initialStep: "phone" | "card";
  /** Already made safe by safeNext() on the server. */
  readonly nextPath: string;
  readonly titleKey: "title" | "titlePlain";
  readonly allowedCountries: readonly string[];
  readonly channel: Channel;
  readonly siteKey: string;
  /** The display name of the record this phone takes over, if any. */
  readonly prefilledName: string | undefined;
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
 * The three steps of sign in (pages/sign-in.md): phone, code, card. A
 * success is shown only after the server said so. Focus moves to each new
 * step's heading.
 */
export function SignInFlow({
  initialStep,
  nextPath,
  titleKey,
  allowedCountries,
  channel: firstChannel,
  siteKey,
  prefilledName,
}: SignInFlowProps) {
  const t = useTranslations("signIn");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const router = useRouter();

  const [step, setStep] = useState<Step>(initialStep);
  const [moved, setMoved] = useState(false);
  const [pending, setPending] = useState<Pending>(undefined);
  const [error, setError] = useState<ShownError | undefined>(undefined);

  const [country, setCountry] = useState(
    allowedCountries.includes(HOME_COUNTRY)
      ? HOME_COUNTRY
      : (allowedCountries[0] ?? HOME_COUNTRY),
  );
  const [nationalNumber, setNationalNumber] = useState("");
  const [sent, setSent] = useState<{ phone: string; channel: Channel }>();
  const [resendAt, setResendAt] = useState(0);
  const [locked, setLocked] = useState(false);
  const [code, setCode] = useState("");

  const [name, setName] = useState(prefilledName ?? "");
  const [position, setPosition] = useState<Position>("any");
  const [suggestion, setSuggestion] = useState<string | undefined>();
  const [requestId] = useState(() => crypto.randomUUID());

  const [token, setToken] = useState<string | undefined>();
  const turnstileRef = useRef<TurnstileHandle>(null);
  // A send asked for before the bot check gave its token waits for it here.
  const waitingRef = useRef<{ channel: Channel; timer: number }>(undefined);

  const goTo = (next: Step) => {
    setError(undefined);
    setStep(next);
    setMoved(true);
  };

  const finish = useCallback(() => {
    router.replace(nextPath);
    router.refresh();
  }, [router, nextPath]);

  const send = async (channel: Channel, captchaToken = token) => {
    const local = parseMobile(country, nationalNumber, allowedCountries);
    if (!local.ok) {
      setError({ key: ERROR_MESSAGE_KEYS[local.error] });
      return;
    }
    if (captchaToken === undefined) {
      if (waitingRef.current === undefined) {
        setPending("send");
        setError(undefined);
        const timer = window.setTimeout(() => {
          waitingRef.current = undefined;
          setPending(undefined);
          setError({ key: ERROR_MESSAGE_KEYS.captcha_failed });
          turnstileRef.current?.reset();
        }, CAPTCHA_WAIT_SECONDS * 1000);
        waitingRef.current = { channel, timer };
      }
      return;
    }

    setPending("send");
    setError(undefined);
    const result = await sendCode({
      country,
      nationalNumber,
      channel,
      captchaToken,
    });
    // A token is good for one request only.
    turnstileRef.current?.reset();
    setPending(undefined);

    if (!result.ok) {
      setError(shownFrom(result));
      return;
    }
    trackEvent("otp_requested");
    setSent(result.data);
    setResendAt(Date.now() + RESEND_SECONDS * 1000);
    setCode("");
    if (step !== "code") {
      goTo("code");
    }
  };

  const verify = async () => {
    if (sent === undefined || code.length !== 6 || pending !== undefined) {
      return;
    }
    setPending("verify");
    setError(undefined);
    const result = await verifyCode({ phone: sent.phone, code });

    if (!result.ok) {
      setPending(undefined);
      const shown = shownFrom(result);
      setError(shown);
      setCode("");
      if (result.error === "too_many_tries") {
        setLocked(true);
        window.setTimeout(
          () => setLocked(false),
          (shown?.waitSeconds ?? RESEND_SECONDS) * 1000,
        );
      }
      return;
    }

    trackEvent("otp_verified");
    if (result.data.status === "ready") {
      finish();
      return;
    }
    if (result.data.prefilledName !== undefined && name === "") {
      setName(result.data.prefilledName);
    }
    setPending(undefined);
    goTo("card");
  };

  const saveCard = async () => {
    setPending("card");
    setError(undefined);
    const result = await createCard({
      requestId,
      displayName: name,
      favouritePosition: position,
    });

    if (!result.ok) {
      setPending(undefined);
      setError(shownFrom(result));
      setSuggestion(
        result.error === "display_name_taken" ? result.detail : undefined,
      );
      return;
    }
    trackEvent("card_created");
    finish();
  };

  const onToken = (value: string | undefined) => {
    setToken(value);
    const waiting = waitingRef.current;
    if (value !== undefined && waiting !== undefined) {
      window.clearTimeout(waiting.timer);
      waitingRef.current = undefined;
      void send(waiting.channel, value);
    }
  };

  const captcha =
    step === "card" ? undefined : (
      <Turnstile
        ref={turnstileRef}
        siteKey={siteKey}
        language={locale}
        onToken={onToken}
        label={t("captcha")}
      />
    );

  return (
    <div className="relative flex flex-col gap-4 md:mx-auto md:mt-4 md:w-[440px] md:rounded-lg md:border md:border-hairline md:bg-surface-1 md:p-8">
      <Link
        href={nextPath}
        aria-label={t("back")}
        className="-ml-2 inline-flex size-11 items-center justify-center rounded-md text-text md:hidden"
      >
        <ArrowLeftIcon aria-hidden="true" className="size-6" />
      </Link>
      <Link
        href={nextPath}
        aria-label={tCommon("close")}
        className="absolute top-3 right-3 hidden size-11 items-center justify-center rounded-md text-text-muted hover:text-text md:inline-flex"
      >
        <XIcon aria-hidden="true" className="size-5" />
      </Link>

      <div key={step} className="step-in">
        {step === "phone" ? (
          <PhoneStep
            titleKey={titleKey}
            channel={firstChannel}
            countries={allowedCountries}
            country={country}
            nationalNumber={nationalNumber}
            onCountry={setCountry}
            onNumber={setNationalNumber}
            onSubmit={() => void send(firstChannel)}
            sending={pending === "send"}
            error={error}
            takeFocus={moved}
            captcha={captcha}
          />
        ) : undefined}

        {step === "code" && sent !== undefined ? (
          <CodeStep
            phone={sent.phone}
            channel={sent.channel}
            code={code}
            onCode={setCode}
            onVerify={() => void verify()}
            onResend={(channel) => void send(channel)}
            onChangeNumber={() => goTo("phone")}
            resendAt={resendAt}
            verifying={pending === "verify"}
            sending={pending === "send"}
            locked={locked}
            error={error}
            takeFocus={moved}
            captcha={captcha}
          />
        ) : undefined}

        {step === "card" ? (
          <CardStep
            name={name}
            position={position}
            onName={(value) => {
              setName(value);
              setSuggestion(undefined);
            }}
            onPosition={setPosition}
            onSubmit={() => void saveCard()}
            saving={pending === "card"}
            error={error}
            suggestion={suggestion}
            takeFocus={moved}
          />
        ) : undefined}
      </div>
    </div>
  );
}
