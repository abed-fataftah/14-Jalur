import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { cn } from "cn";
import { holdsPower, isOwner } from "@/lib/auth/admin-gate";
import type { PersonCaller } from "@/lib/auth/caller";

type TabKey = "receipts" | "owed" | "cash" | "statement" | "settings";

type PaymentsTabsProps = {
  readonly current: TabKey;
  /** Who is looking: each tab shows only to those who may open it. */
  readonly caller: PersonCaller;
};

const TABS = [
  { key: "receipts", href: "/admin/payments" },
  { key: "owed", href: "/admin/payments/owed" },
  { key: "cash", href: "/admin/payments/cash" },
  { key: "statement", href: "/admin/payments/statement" },
  { key: "settings", href: "/admin/settings/payments" },
] as const;

/** Whether the caller may open a payments tab. Pure. */
function mayOpen(caller: PersonCaller, key: TabKey): boolean {
  switch (key) {
    case "receipts":
    case "owed":
      return holdsPower(caller, "payments");
    case "cash":
      return holdsPower(caller, "cash");
    case "statement":
    case "settings":
      return isOwner(caller);
  }
}

/**
 * The links between the admin payment pages: receipts and owed (payments),
 * cash (cash, spec 0008 AC-27), statement (owner, AC-51) and settings
 * (owner, AC-21).
 */
export async function PaymentsTabs({ current, caller }: PaymentsTabsProps) {
  const t = await getTranslations("payments.tabs");
  return (
    <nav aria-label={t("label")} className="border-b border-hairline">
      <ul className="flex flex-wrap gap-x-6">
        {TABS.filter((tab) => mayOpen(caller, tab.key)).map((tab) => (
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
        ))}
      </ul>
    </nav>
  );
}
