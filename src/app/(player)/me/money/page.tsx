import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ArrowLeftIcon } from "lucide-react";
import { SupportScreen } from "@/components/shell/support-screen";
import { MoneyView } from "@/features/payments/components/money-view";
import { getMoney } from "@/features/payments/queries";
import { getCaller } from "@/lib/auth/caller";
import { signInPath } from "@/lib/auth/safe-next";
import { toViewer } from "@/lib/auth/viewer";
import { getClubSettings } from "@/lib/club";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("payments.money");
  return { title: t("title"), robots: { index: false, follow: false } };
}

// My money (spec 0008, AC-19): what I owe, my credit, my open charges and
// receipts, and payments other people made for me.
export default async function MyMoneyPage() {
  const caller = await getCaller();
  if (caller.kind !== "person") {
    redirect(signInPath("/me/money"));
  }
  const [read, t, { currency, timeZone }] = await Promise.all([
    getMoney(caller, undefined),
    getTranslations("payments.money"),
    getClubSettings(),
  ]);
  if (!read.ok) {
    return (
      <SupportScreen
        kind="noAccess"
        viewer={toViewer(caller)}
        onRetry={undefined}
      />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <Link
        href="/me"
        className="inline-flex min-h-11 items-center gap-2 self-start text-text-muted hover:text-text"
      >
        <ArrowLeftIcon aria-hidden="true" className="size-5" />
        {t("back")}
      </Link>
      <h1 className="type-title md:type-display">{t("title")}</h1>
      <MoneyView
        money={read.data}
        clubId={caller.clubId}
        currency={currency}
        timeZone={timeZone}
      />
    </div>
  );
}
