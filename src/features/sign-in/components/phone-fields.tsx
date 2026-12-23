"use client";

import { useId, useMemo } from "react";
import { useLocale, useTranslations } from "next-intl";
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
import { ErrorLine, type ShownError } from "./shown-error";

type PhoneFieldsProps = {
  readonly label: string;
  readonly countries: readonly string[];
  readonly country: string;
  readonly nationalNumber: string;
  readonly onCountry: (country: string) => void;
  readonly onNumber: (value: string) => void;
  readonly locked: boolean;
  readonly error: ShownError | undefined;
};

/**
 * A country button (its calling code) and the mobile number typed after it,
 * with the error under them. Used by sign in, Me's number change and the
 * owner's phone move.
 */
export function PhoneFields({
  label,
  countries,
  country,
  nationalNumber,
  onCountry,
  onNumber,
  locked,
  error,
}: PhoneFieldsProps) {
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

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={ids.number} className="type-label">
        {label}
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
          disabled={locked}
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
          readOnly={locked}
          aria-invalid={error !== undefined || undefined}
          aria-describedby={error === undefined ? undefined : ids.error}
        />
      </div>
      <ErrorLine id={ids.error} error={error} />
    </div>
  );
}

/** The country a phone form starts on: Malaysia when allowed. Pure. */
export function firstCountry(countries: readonly string[]): string {
  return countries.includes("MY") ? "MY" : (countries[0] ?? "MY");
}
