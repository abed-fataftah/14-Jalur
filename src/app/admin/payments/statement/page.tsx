import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { BadgeCheckIcon, TriangleAlertIcon } from "lucide-react";
import { SupportScreen } from "@/components/shell/support-screen";
import { buttonVariants } from "@/components/ui/button";
import { PaymentsTabs } from "@/features/payments/components/payments-tabs";
import { StatementImport } from "@/features/payments/components/statement-import";
import {
  getStatementView,
  STATEMENT_PAGE_SIZE,
} from "@/features/payments/queries";
import { pageFromAddress } from "@/features/payments/schemas";
import { getCaller } from "@/lib/auth/caller";
import { signInPath } from "@/lib/auth/safe-next";
import { toViewer } from "@/lib/auth/viewer";
import { getClubSettings } from "@/lib/club";
import { formatMoney } from "@/lib/money";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("payments.statement");
  return { title: t("title") };
}

// The Statement tab (spec 0008, AC-49 to AC-51), owner only: import a
// Maybank CSV, then see which receipts have money behind them, which do not,
// and money that came in with no receipt. Anyone else sees "Owners only".
export default async function StatementPage({
  searchParams,
}: PageProps<"/admin/payments/statement">) {
  const caller = await getCaller();
  if (caller.kind !== "person") {
    redirect(signInPath("/admin/payments/statement"));
  }
  const query = await searchParams;
  const page = pageFromAddress(query.page);
  const [read, t, format, locale, { currency, timeZone }] = await Promise.all([
    getStatementView(caller, page),
    getTranslations("payments.statement"),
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
  const view = read.data;
  const money = (sen: number) => formatMoney(sen, currency, locale);
  const when = (iso: string) =>
    format.dateTime(new Date(iso), {
      timeZone,
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
    });
  // A statement period is a plain date: shown as written, never moved by a zone.
  const date = (day: string) =>
    format.dateTime(new Date(`${day}T00:00:00Z`), {
      timeZone: "UTC",
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  const pages = Math.max(
    1,
    Math.ceil(
      Math.max(view.foundTotal, view.missingTotal, view.looseTotal) /
        STATEMENT_PAGE_SIZE,
    ),
  );

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <h1 className="type-title md:type-display">{t("title")}</h1>
        <p className="max-w-prose text-text-muted">{t("intro")}</p>
      </div>
      <PaymentsTabs current="statement" caller={caller} />

      <section
        aria-labelledby="statement-import"
        className="flex flex-col gap-3"
      >
        <h2 id="statement-import" className="type-h2">
          {t("importTitle")}
        </h2>
        <StatementImport />
      </section>

      <section
        aria-labelledby="statement-imports"
        className="flex flex-col gap-3"
      >
        <h2 id="statement-imports" className="type-h2">
          {t("importsTitle")}
        </h2>
        {view.imports.length === 0 ? (
          <p className="text-text-muted">{t("importsEmpty")}</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {view.imports.map((item) => (
              <li key={item.statementId} className="type-small">
                {t("importRow", {
                  from: date(item.periodFrom),
                  to: date(item.periodTo),
                  count: item.lineCount,
                  when: when(item.createdAt),
                })}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section
        aria-labelledby="statement-missing"
        className="flex flex-col gap-3"
      >
        <div className="flex flex-col gap-1">
          <h2 id="statement-missing" className="type-h2">
            {t("missingTitle")}
          </h2>
          <p className="max-w-prose text-text-muted type-small">
            {t("missingHint")}
          </p>
        </div>
        {view.missing.length === 0 ? (
          <p className="text-text-muted">{t("missingEmpty")}</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {view.missing.map((item) => (
              <li
                key={item.proofId}
                className="flex flex-col gap-1 rounded-lg border border-warning bg-surface-1 p-4"
              >
                <span className="flex items-start gap-2 font-semibold">
                  <TriangleAlertIcon
                    aria-hidden="true"
                    className="mt-0.5 size-4 flex-none text-warning"
                  />
                  {t("missingRow", {
                    name: item.senderName,
                    amount: money(item.amountSen ?? item.claimedAmountSen),
                    when: item.paidAt === undefined ? "" : when(item.paidAt),
                  })}
                </span>
                {item.status === "approved" ? (
                  <span className="type-small">
                    {t("missingApproved", { name: item.senderName })}{" "}
                    {item.senderMemberId === undefined ? undefined : (
                      <Link
                        href={`/admin/players/${item.senderMemberId}`}
                        className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-highlight"
                      >
                        {t("missingApprovedLink", { name: item.senderName })}
                      </Link>
                    )}
                  </span>
                ) : (
                  <Link
                    href={`/admin/payments?proof=${item.proofId}`}
                    className="inline-flex min-h-11 items-center self-start underline underline-offset-4 type-small hover:text-highlight"
                  >
                    {t("missingWaiting")}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section
        aria-labelledby="statement-found"
        className="flex flex-col gap-3"
      >
        <h2 id="statement-found" className="type-h2">
          {t("foundTitle")}
        </h2>
        {view.found.length === 0 ? (
          <p className="text-text-muted">{t("foundEmpty")}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {view.found.map((item) => (
              <li key={item.proofId} className="flex flex-col gap-0.5">
                <span className="flex items-start gap-2">
                  <BadgeCheckIcon
                    aria-hidden="true"
                    className="mt-0.5 size-4 flex-none text-success"
                  />
                  {t("foundRow", {
                    name: item.senderName,
                    amount: money(item.amountSen),
                    when: when(item.postedAt),
                  })}
                </span>
                <span className="pl-6 break-all text-text-muted type-small">
                  {t("lineDetail", {
                    reference: item.reference ?? t("noReference"),
                    description: item.description,
                  })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section
        aria-labelledby="statement-loose"
        className="flex flex-col gap-3"
      >
        <div className="flex flex-col gap-1">
          <h2 id="statement-loose" className="type-h2">
            {t("looseTitle")}
          </h2>
          <p className="max-w-prose text-text-muted type-small">
            {t("looseHint")}
          </p>
        </div>
        {view.loose.length === 0 ? (
          <p className="text-text-muted">{t("looseEmpty")}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {view.loose.map((item) => (
              <li key={item.lineId} className="flex flex-col gap-0.5">
                <span className="tabular-nums">
                  {t("looseRow", {
                    amount: money(item.amountSen),
                    when: when(item.postedAt),
                  })}
                </span>
                <span className="break-all text-text-muted type-small">
                  {t("lineDetail", {
                    reference: item.reference ?? t("noReference"),
                    description: item.description,
                  })}
                </span>
                {item.ambiguous ? (
                  <span className="text-warning type-small">
                    {t("ambiguous")}
                  </span>
                ) : undefined}
              </li>
            ))}
          </ul>
        )}
      </section>

      {pages > 1 ? (
        <nav aria-label={t("pages")} className="flex items-center gap-4">
          {page > 0 ? (
            <Link
              href={`/admin/payments/statement?page=${page}`}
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
              href={`/admin/payments/statement?page=${page + 2}`}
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
