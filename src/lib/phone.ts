import {
  getCountryCallingCode,
  isSupportedCountry,
  parsePhoneNumberFromString,
  type CountryCode,
} from "libphonenumber-js/mobile";

/** The country every club allows (clubs.allowed_phone_countries always holds it). */
export const HOME_COUNTRY = "MY";

export type PhoneResult =
  | { readonly ok: true; readonly e164: string; readonly country: string }
  | {
      readonly ok: false;
      readonly error: "invalid_phone" | "country_not_allowed";
    };

function asCountry(code: string): CountryCode | undefined {
  return isSupportedCountry(code) ? code : undefined;
}

/**
 * Turns a country and the number typed after its code into an E.164 phone,
 * accepted only when it is a mobile number (or a number the country cannot
 * tell from a fixed line) of an allowed country. Pure: the browser runs it for
 * a quick answer and the server runs it again before any code is sent.
 */
export function parseMobile(
  country: string,
  nationalNumber: string,
  allowedCountries: readonly string[],
): PhoneResult {
  const code = asCountry(country);
  if (code === undefined) {
    return { ok: false, error: "invalid_phone" };
  }
  if (!allowedCountries.includes(code)) {
    return { ok: false, error: "country_not_allowed" };
  }

  const parsed = parsePhoneNumberFromString(nationalNumber.trim(), code);
  if (parsed === undefined || !parsed.isValid()) {
    return { ok: false, error: "invalid_phone" };
  }
  // A number typed with another country's "+" code is judged by that country.
  const numberCountry = parsed.country ?? code;
  if (!allowedCountries.includes(numberCountry)) {
    return { ok: false, error: "country_not_allowed" };
  }
  const type = parsed.getType();
  if (type !== "MOBILE" && type !== "FIXED_LINE_OR_MOBILE") {
    return { ok: false, error: "invalid_phone" };
  }
  return { ok: true, e164: parsed.number, country: numberCountry };
}

/** Checks an E.164 phone against the allowed countries. Pure. */
export function parseE164(
  phone: string,
  allowedCountries: readonly string[],
): PhoneResult {
  const parsed = parsePhoneNumberFromString(phone.trim());
  if (parsed?.country === undefined) {
    return { ok: false, error: "invalid_phone" };
  }
  return parseMobile(parsed.country, parsed.nationalNumber, allowedCountries);
}

/** The "+60" style calling code of a country, for the country button. Pure. */
export function callingCode(country: string): string {
  const code = asCountry(country);
  return code === undefined ? "" : `+${getCountryCallingCode(code)}`;
}

/** The last 4 digits of a phone, the only part lists and logs may show. Pure. */
export function lastFour(phone: string): string {
  return phone.replace(/\D/g, "").slice(-4);
}

/** A phone shown with only its last 4 digits, as "+60 •••• 6701". Pure. */
export function maskedPhone(phone: string): string {
  const parsed = parsePhoneNumberFromString(phone);
  const prefix = parsed === undefined ? "" : `+${parsed.countryCallingCode} `;
  return `${prefix}•••• ${lastFour(phone)}`;
}
