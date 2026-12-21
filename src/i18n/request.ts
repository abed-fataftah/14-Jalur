import { cookies } from "next/headers";
import { getRequestConfig } from "next-intl/server";
import { getClubSettings } from "@/lib/club";

/** Languages with a message file. Adding one means adding messages/<code>.json. */
export const LOCALES = ["en"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";
export const LOCALE_COOKIE = "locale";

function isLocale(value: string | undefined): value is Locale {
  return LOCALES.some((locale) => locale === value);
}

/**
 * The one place that gives next-intl the language, the club's time zone and
 * the club's currency for each request. The language comes from the "locale"
 * cookie and falls back to English. Links never carry a language.
 */
export default getRequestConfig(async () => {
  const cookieStore = await cookies();
  const cookieLocale = cookieStore.get(LOCALE_COOKIE)?.value;
  const locale = isLocale(cookieLocale) ? cookieLocale : DEFAULT_LOCALE;
  const club = await getClubSettings();

  return {
    locale,
    timeZone: club.timeZone,
    messages: (await import(`../../messages/${locale}.json`)).default,
    formats: {
      number: {
        money: { style: "currency", currency: club.currency },
      },
    },
  };
});
