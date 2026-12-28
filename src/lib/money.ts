/** The region whose own symbol a currency is shown with: ringgit as RM, not MYR. */
const CURRENCY_REGION: Readonly<Record<string, string>> = { MYR: "MY" };

/** Adds the currency's region to a bare language tag ("en" with MYR is "en-MY"). */
function moneyLocale(locale: string, currency: string): string {
  const region = CURRENCY_REGION[currency];
  return region === undefined || locale.includes("-")
    ? locale
    : `${locale}-${region}`;
}

/**
 * The one way to show money. Money is stored as a whole number of the
 * smallest unit (sen for MYR) in columns ending in _sen. No other code may
 * turn that number into ringgit.
 */
export function formatMoney(
  sen: number,
  currency: string,
  locale: string = "en",
): string {
  if (!Number.isSafeInteger(sen)) {
    throw new Error(`formatMoney needs a whole number of sen, got ${sen}`);
  }
  const format = new Intl.NumberFormat(moneyLocale(locale, currency), {
    style: "currency",
    currency,
  });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  return format.format(sen / 10 ** digits);
}

/** The most a price or field cost can be: RM 9,999.99 in sen. */
export const MAX_PRICE_SEN = 999_999;

const RINGGIT_TEXT = /^(\d{1,4})(?:\.(\d{1,2}))?$/;

export type RinggitParse =
  | { readonly ok: true; readonly sen: number }
  | { readonly ok: false; readonly error: "invalid_input" };

/**
 * Turns ringgit typed in a form ("10", "10.5", "10.50") into whole sen with
 * exact decimal parsing, no floating point. Refuses commas, "RM", more than
 * two decimals and anything above 9999.99. Pure.
 */
export function ringgitToSen(text: string): RinggitParse {
  const match = RINGGIT_TEXT.exec(text.trim());
  if (match === null) {
    return { ok: false, error: "invalid_input" };
  }
  const whole = Number.parseInt(match[1] ?? "0", 10);
  const fraction = Number.parseInt((match[2] ?? "").padEnd(2, "0"), 10);
  return { ok: true, sen: whole * 100 + fraction };
}

/**
 * Whole sen as the plain ringgit text a form field holds ("15", "15.50"),
 * the reverse of ringgitToSen, for filling in the edit form. Not for showing
 * money on a screen: that is formatMoney's job. Pure.
 */
export function senToRinggitText(sen: number): string {
  if (!Number.isSafeInteger(sen) || sen < 0) {
    throw new Error(
      `senToRinggitText needs whole sen of zero or more, got ${sen}`,
    );
  }
  const whole = Math.floor(sen / 100);
  const fraction = sen % 100;
  return fraction === 0
    ? String(whole)
    : `${whole}.${String(fraction).padStart(2, "0")}`;
}
