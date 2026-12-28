import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { ArrowLeftIcon } from "lucide-react";
import { cn } from "cn";
import { SupportScreen } from "@/components/shell/support-screen";
import { Badge } from "@/components/ui/badge";
import { HandoverButton } from "@/features/payments/components/handover-button";
import { PaymentsTabs } from "@/features/payments/components/payments-tabs";
import { PaymentsLive } from "@/features/payments/components/use-payments-live";
import { getCashPage, type CashPage } from "@/features/payments/queries";
import { adminGate } from "@/lib/auth/admin-gate";
import { getCaller } from "@/lib/auth/caller";
import { toViewer } from "@/lib/auth/viewer";
import { getClubSettings } from "@/lib/club";
import { formatMoney } from "@/lib/money";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("payments.cashPage");
  return { title: t("title") };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LINK =
  "inline-flex min-h-11 items-center gap-2 underline underline-offset-4 hover:text-highlight";

// Cash held (spec 0008, AC-27, AC-28): the owner sees everyone holding the
// club's cash and records handovers; ?person= opens one person's entries.
// A helper with cash sees only their own held amount and entries.
export default async function CashPageRoute({
  searchParams,
}: PageProps<"/admin/payments/cash">) {
  const query = await searchParams;
  const caller = await getCaller();
  const gate = adminGate(caller, "/admin/payments/cash", "cash");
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

  const personId =
    typeof query.person === "string" && UUID.test(query.person)
      ? query.person
      : undefined;
  const [read, t, tKind, format, locale, { currency, timeZone }] =
    await Promise.all([
      getCashPage(gate.caller, personId),
      getTranslations("payments.cashPage"),
      getTranslations("payments.cashPage.kind"),
      getFormatter(),
      getLocale(),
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
  const money = (sen: number) => formatMoney(sen, currency, locale);
  const page: CashPage = read.data;
  const one = page.entries === undefined ? undefined : page.holders[0];

  return (
    <div className="flex flex-col gap-6">
      <PaymentsLive clubId={gate.caller.clubId} />
      <div className="flex flex-col gap-2">
        <h1 className="type-title md:type-display">{t("title")}</h1>
        <p className="max-w-prose text-text-muted">
          {page.isOwner ? t("introOwner") : t("introHelper")}
        </p>
      </div>
      <PaymentsTabs current="cash" caller={gate.caller} />

      {page.isOwner && one !== undefined ? (
        <Link
          href="/admin/payments/cash"
          className="inline-flex min-h-11 items-center gap-2 self-start text-text-muted hover:text-text"
        >
          <ArrowLeftIcon aria-hidden="true" className="size-5" />
          {t("back")}
        </Link>
      ) : undefined}

      {page.holders.length === 0 ? (
        <p className="text-text-muted">{t("empty")}</p>
      ) : (
        <ul className="flex flex-col">
          {page.holders.map((holder) => (
            <li
              key={holder.personId}
              className="flex flex-col gap-2 border-b border-hairline py-3 md:flex-row md:items-center md:gap-4"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-semibold">{holder.name}</span>
                  {holder.isOwner ? (
                    <Badge variant="neutral">{t("owner")}</Badge>
                  ) : undefined}
                </span>
                <span className="tabular-nums type-h3">
                  {t("holds", { amount: money(holder.heldSen) })}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                {page.isOwner && one === undefined ? (
                  <Link
                    href={`/admin/payments/cash?person=${holder.personId}`}
                    className={LINK}
                  >
                    {t("openEntries", { name: holder.name })}
                  </Link>
                ) : undefined}
                {page.isOwner && !holder.isOwner && holder.heldSen > 0 ? (
                  <HandoverButton
                    fromPersonId={holder.personId}
                    fromName={holder.name}
                    heldSen={holder.heldSen}
                    currency={currency}
                  />
                ) : undefined}
              </div>
            </li>
          ))}
        </ul>
      )}

      {page.entries === undefined || one === undefined ? undefined : (
        <section aria-labelledby="cash-entries" className="flex flex-col gap-2">
          <h2 id="cash-entries" className="type-h2">
            {t("entriesTitle", { name: one.name })}
          </h2>
          {page.entries.length === 0 ? (
            <p className="text-text-muted">{t("entriesEmpty")}</p>
          ) : (
            <ul className="flex flex-col">
              {page.entries.map((entry) => (
                <li
                  key={entry.id}
                  className="flex items-center justify-between gap-4 border-b border-hairline py-3"
                >
                  <span className="flex flex-col gap-1">
                    <span className={cn(entry.reversed && "line-through")}>
                      {tKind(entry.kind, { name: entry.otherName })}
                    </span>
                    <span className="text-text-muted type-small">
                      {format.dateTime(new Date(entry.at), {
                        timeZone,
                        day: "numeric",
                        month: "short",
                        hour: "numeric",
                        minute: "2-digit",
                      })}
                      {entry.reversed ? ` · ${t("reversed")}` : ""}
                    </span>
                  </span>
                  <span
                    className={cn(
                      "tabular-nums",
                      entry.reversed && "text-text-muted line-through",
                    )}
                  >
                    {entry.kind === "cash_in"
                      ? money(entry.amountSen)
                      : t("minus", { amount: money(entry.amountSen) })}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
