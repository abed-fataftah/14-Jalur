"use client";

import { useId, useMemo, type FormEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { callingCode } from "@/lib/phone";
import { StepHeading } from "./step-heading";
import type { ShownError } from "./shown-error";
import { ErrorLine } from "./shown-error";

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
  readonly captcha: React.ReactNode;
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
  const locale = useLocale();
  const ids = { number: useId(), country: useId(), error: useId() };

  const items = useMemo(() => {
    const names = new Intl.DisplayNames([locale], { type: "region" });
    return countries.map((code) => ({
      value: code,
      label: `${names.of(code) ?? code} ${callingCode(code)}`,
    }));
  }, [countries, locale]);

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

      <div className="flex flex-col gap-2">
        <label htmlFor={ids.number} className="type-label">
          {t("phone.label")}
        </label>
        <div className="flex gap-2">
          <span id={ids.country} className="sr-only">
            {t("phone.country")}
          </span>
          <Select
            items={items}
            value={country}
            onValueChange={(value) => {
              if (typeof value === "string") {
                onCountry(value);
              }
            }}
            disabled={sending}
          >
            <SelectTrigger
              aria-labelledby={ids.country}
              className="w-[84px] flex-none md:w-24"
            >
              <SelectValue>{() => callingCode(country)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {items.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <Input
            id={ids.number}
            type="tel"
            inputMode="tel"
            autoComplete="tel-national"
            value={nationalNumber}
            onChange={(event) => onNumber(event.target.value)}
            readOnly={sending}
            aria-invalid={error !== undefined || undefined}
            aria-describedby={error === undefined ? undefined : ids.error}
          />
        </div>
        <ErrorLine id={ids.error} error={error} />
      </div>

      {captcha}

      <Button type="submit" className="w-full" loading={sending}>
        {t("send")}
      </Button>
      <p className="text-text-muted type-small">{t("legal")}</p>
    </form>
  );
}
