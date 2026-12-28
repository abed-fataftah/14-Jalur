import Link from "next/link";
import { ChevronRightIcon, WalletIcon } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { getMyOwedSen, getMyPayStatus } from "@/features/payments/queries";
import type { Caller } from "@/lib/auth/caller";
import { getClubSettings } from "@/lib/club";
import { calendarWords } from "@/lib/game-time";
import { formatMoney } from "@/lib/money";

type OweBannerProps = {
  readonly caller: Caller;
};

/**
 * "You owe {amount}" (spec 0008, AC-20) on the games list and the pitch,
 * for a player who owes anything. It opens the pay screen on "My balance".
 * When a game's payment is overdue (AC-37) it says so, oldest game first.
 */
export async function OweBanner({ caller }: OweBannerProps) {
  const [owedSen, status] = await Promise.all([
    getMyOwedSen(caller),
    getMyPayStatus(caller),
  ]);
  if (owedSen <= 0) {
    return undefined;
  }
  const [t, locale, { currency }] = await Promise.all([
    getTranslations("payments.banner"),
    getLocale(),
    getClubSettings(),
  ]);
  const oldest = status.overdue[0];
  const due =
    oldest === undefined ? undefined : calendarWords(oldest.gameDate, locale);

  return (
    <Link
      href="/pay"
      className="flex min-h-14 items-center gap-3 rounded-lg border border-warning bg-surface-1 px-4 py-3 transition-colors duration-(--dur-fast-2) ease-(--ease-standard) hover:bg-surface-2"
    >
      <WalletIcon
        aria-hidden="true"
        className="size-5 flex-none text-warning"
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="font-semibold tabular-nums">
          {t("owe", { amount: formatMoney(owedSen, currency, locale) })}
        </span>
        {due === undefined ? (
          <span className="text-text-muted type-small">{t("help")}</span>
        ) : (
          <span className="font-semibold text-warning type-small">
            {t("overdue", {
              weekday: due.weekdayShort,
              day: due.day,
              month: due.monthShort,
            })}
          </span>
        )}
      </span>
      <span className="flex flex-none items-center gap-1 type-label">
        {t("pay")}
        <ChevronRightIcon aria-hidden="true" className="size-4" />
      </span>
    </Link>
  );
}
