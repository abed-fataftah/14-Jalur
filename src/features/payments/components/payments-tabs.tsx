import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { cn } from "cn";

type PaymentsTabsProps = {
  readonly current: "receipts" | "owed" | "settings";
  /** Settings are the owner's only (AC-21). */
  readonly showSettings: boolean;
};

const TABS = [
  { key: "receipts", href: "/admin/payments" },
  { key: "owed", href: "/admin/payments/owed" },
  { key: "settings", href: "/admin/settings/payments" },
] as const;

/** The links between the admin payment pages: receipts, owed and (owner) settings. */
export async function PaymentsTabs({
  current,
  showSettings,
}: PaymentsTabsProps) {
  const t = await getTranslations("payments.tabs");
  return (
    <nav aria-label={t("label")} className="border-b border-hairline">
      <ul className="flex flex-wrap gap-x-6">
        {TABS.filter((tab) => tab.key !== "settings" || showSettings).map(
          (tab) => (
            <li key={tab.key}>
              <Link
                href={tab.href}
                aria-current={tab.key === current ? "page" : undefined}
                className={cn(
                  "-mb-px inline-flex min-h-11 items-center border-b-2 transition-colors duration-(--dur-fast-2) ease-(--ease-standard) type-label",
                  tab.key === current
                    ? "border-highlight text-text"
                    : "border-transparent text-text-muted hover:text-text",
                )}
              >
                {t(tab.key)}
              </Link>
            </li>
          ),
        )}
      </ul>
    </nav>
  );
}
