import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ArrowLeftIcon } from "lucide-react";
import { SupportScreen } from "@/components/shell/support-screen";
import { MoneyView } from "@/features/payments/components/money-view";
import { getMoney, personOfMember } from "@/features/payments/queries";
import { adminGate } from "@/lib/auth/admin-gate";
import { getCaller } from "@/lib/auth/caller";
import { toViewer } from "@/lib/auth/viewer";
import { getClubSettings } from "@/lib/club";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("payments.money");
  return { title: t("adminTitle") };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A player's money for an admin with payments or cash over them (spec 0008,
// AC-19; spec 0011, AC-22): the same view as /me/money, plus "Add receipt for
// {name}" with payments, Record cash and Refund by the powers held. Addressed
// by the member id, like the rest of /admin/players.
export default async function PlayerMoneyPage({
  params,
}: PageProps<"/admin/players/[memberId]/money">) {
  const { memberId } = await params;
  const caller = await getCaller();
  const gate = adminGate(caller, `/admin/players/${memberId}/money`, [
    "payments",
    "cash",
  ]);
  if (gate.kind === "signIn") {
    redirect(gate.to);
  }
  if (gate.kind === "noAccess") {
    return (
      <SupportScreen
        kind="noAccess"
        viewer={toViewer(caller)}
        onRetry={undefined}
      />
    );
  }
  if (!UUID.test(memberId)) {
    notFound();
  }
  const personId = await personOfMember(gate.caller, memberId);
  if (personId === undefined) {
    notFound();
  }

  const [read, t, { currency, timeZone }] = await Promise.all([
    getMoney(gate.caller, personId),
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
        href="/admin/payments/owed"
        className="inline-flex min-h-11 items-center gap-2 self-start text-text-muted hover:text-text"
      >
        <ArrowLeftIcon aria-hidden="true" className="size-5" />
        {t("backToOwed")}
      </Link>
      <h1 className="type-title md:type-display">
        {t("titleFor", { name: read.data.name })}
      </h1>
      <MoneyView
        money={read.data}
        clubId={gate.caller.clubId}
        currency={currency}
        timeZone={timeZone}
      />
    </div>
  );
}
