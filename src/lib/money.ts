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
  const format = new Intl.NumberFormat(locale, { style: "currency", currency });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  return format.format(sen / 10 ** digits);
}
