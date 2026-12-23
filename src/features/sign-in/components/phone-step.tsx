"use client";

import type { FormEvent, ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { PhoneFields } from "./phone-fields";
import type { ShownError } from "./shown-error";
import { StepHeading } from "./step-heading";

type PhoneStepProps = {
  readonly titleKey: "title" | "titlePlain";
  readonly channel: "whatsapp" | "sms";
  readonly countries: readonly string[];
  readonly country: string;
  readonly nationalNumber: string;
  readonly onCountry: (country: string) => void;
  readonly onNumber: (value: string) => void;
  readonly onSubmit: () => void;
  readonly sending: boolean;
  readonly error: ShownError | undefined;
  readonly takeFocus: boolean;
  readonly captcha: ReactNode;
};

/** Step 1: the country and mobile number, then Send code. */
export function PhoneStep({
  titleKey,
  channel,
  countries,
  country,
  nationalNumber,
  onCountry,
  onNumber,
  onSubmit,
  sending,
  error,
  takeFocus,
  captcha,
}: PhoneStepProps) {
  const t = useTranslations("signIn");

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit();
  };

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-4">
      <StepHeading takeFocus={takeFocus}>{t(titleKey)}</StepHeading>
      <p className="text-text-muted">
        {channel === "whatsapp" ? t("body") : t("bodySms")}
      </p>

      <PhoneFields
        label={t("phone.label")}
        countries={countries}
        country={country}
        nationalNumber={nationalNumber}
        onCountry={onCountry}
        onNumber={onNumber}
        locked={sending}
        error={error}
      />

      {captcha}

      <Button type="submit" className="w-full" loading={sending}>
        {t("send")}
      </Button>
      <p className="text-text-muted type-small">{t("legal")}</p>
    </form>
  );
}
