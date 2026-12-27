import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { SupportScreen } from "@/components/shell/support-screen";
import { buttonVariants } from "@/components/ui/button";
import { PaymentsTabs } from "@/features/payments/components/payments-tabs";
import { PaymentsLive } from "@/features/payments/components/use-payments-live";
import { getOwedList, OWED_PAGE_SIZE } from "@/features/payments/queries";
import { pageFromAddress } from "@/features/payments/schemas";
import { adminGate, isOwner } from "@/lib/auth/admin-gate";
import { getCaller } from "@/lib/auth/caller";
import { toViewer } from "@/lib/auth/viewer";
import { getClubSettings } from "@/lib/club";
import { formatMoney } from "@/lib/money";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("payments.owed");
  return { title: t("title") };
}

// The owed list (spec 0008, AC-18): everyone who owes, oldest open charge
// first, 30 a page. A row opens that person's money view.
export default async function OwedPage({
  searchParams,
}: PageProps<"/admin/payments/owed">) {
  const query = await searchParams;
  const caller = await getCaller();
  const gate = adminGate(caller, "/admin/payments/owed", "payments");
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

  const page = pageFromAddress(query.page);
  const [read, t, format, locale, { currency, timeZone }] = await Promise.all([
    getOwedList(gate.caller, page),
    getTranslations("payments.owed"),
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
  const pages = Math.max(1, Math.ceil(read.data.total / OWED_PAGE_SIZE));

  return (
    <div className="flex flex-col gap-6">
      <PaymentsLive clubId={gate.caller.clubId} />
      <div className="flex flex-col gap-2">
        <h1 className="type-title md:type-display">{t("title")}</h1>
        <p className="max-w-prose text-text-muted">
          {t("intro", { n: read.data.total })}
        </p>
      </div>
      <PaymentsTabs current="owed" showSettings={isOwner(gate.caller)} />
      {read.data.rows.length === 0 ? (
        <p className="text-text-muted">{t("empty")}</p>
      ) : (
        <ul className="flex flex-col">
          {read.data.rows.map((row) => {
            const body = (
              <>
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="font-semibold">
                    {row.last4 === undefined
                      ? row.name
                      : t("who", { name: row.name, last4: row.last4 })}
                  </span>
                  <span className="text-text-muted type-small">
                    {[
                      t("since", {
                        date: format.dateTime(new Date(row.oldestAt), {
                          timeZone,
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        }),
                      }),
                      row.creditSen > 0
                        ? t("credit", { amount: money(row.creditSen) })
                        : undefined,
                      row.waiting > 0
                        ? t("waiting", { n: row.waiting })
                        : undefined,
                    ]
                      .filter((part) => part !== undefined)
                      .join(" · ")}
                  </span>
                </span>
                <span className="flex-none font-semibold tabular-nums">
                  {money(row.owedSen)}
                </span>
              </>
            );
            return (
              <li key={row.personId} className="border-b border-hairline">
                {row.memberId === undefined ? (
                  <span className="flex min-h-16 items-center gap-4 py-3">
                    {body}
                  </span>
                ) : (
                  <Link
                    href={`/admin/players/${row.memberId}/money`}
                    className="flex min-h-16 items-center gap-4 py-3 transition-colors duration-(--dur-fast-2) ease-(--ease-standard) hover:bg-surface-2"
                  >
                    {body}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {pages > 1 ? (
        <nav aria-label={t("pages")} className="flex items-center gap-4">
          {page > 0 ? (
            <Link
              href={`/admin/payments/owed?page=${page}`}
              className={buttonVariants({ variant: "secondary" })}
            >
              {t("previous")}
            </Link>
          ) : undefined}
          <span className="text-text-muted">
            {t("pageOf", { page: page + 1, pages })}
          </span>
          {page + 1 < pages ? (
            <Link
              href={`/admin/payments/owed?page=${page + 2}`}
              className={buttonVariants({ variant: "secondary" })}
            >
              {t("next")}
            </Link>
          ) : undefined}
        </nav>
      ) : undefined}
    </div>
  );
}
