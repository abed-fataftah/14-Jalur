import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { SupportScreen } from "@/components/shell/support-screen";
import { buttonVariants } from "@/components/ui/button";
import { PaymentsTabs } from "@/features/payments/components/payments-tabs";
import { ProofQueue } from "@/features/payments/components/proof-queue";
import { getProofQueue, QUEUE_PAGE_SIZE } from "@/features/payments/queries";
import { pageFromAddress } from "@/features/payments/schemas";
import { adminGate } from "@/lib/auth/admin-gate";
import { getCaller } from "@/lib/auth/caller";
import { toViewer } from "@/lib/auth/viewer";
import { getClubSettings } from "@/lib/club";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("payments.queue");
  return { title: t("title") };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The receipts queue (spec 0008, AC-9): every waiting receipt from every
// game, oldest first, 20 a page, for the owner and payments helpers.
export default async function PaymentsPage({
  searchParams,
}: PageProps<"/admin/payments">) {
  const query = await searchParams;
  const caller = await getCaller();
  const gate = adminGate(caller, "/admin/payments", "payments");
  if (gate.kind === "signIn") {
    redirect(gate.to);
  }
  if (gate.kind === "noAccess") {
    // A helper with cash but not payments has only the cash page (AC-27).
    if (adminGate(caller, "/admin/payments/cash", "cash").kind === "open") {
      redirect("/admin/payments/cash");
    }
    return (
      <SupportScreen
        kind="noAccess"
        viewer={toViewer(caller)}
        onRetry={undefined}
      />
    );
  }

  const page = pageFromAddress(query.page);
  const openProofId =
    typeof query.proof === "string" && UUID.test(query.proof)
      ? query.proof
      : undefined;
  const [read, t, { currency, timeZone }] = await Promise.all([
    getProofQueue(gate.caller, page),
    getTranslations("payments.queue"),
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
  const pages = Math.max(1, Math.ceil(read.data.total / QUEUE_PAGE_SIZE));

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="type-title md:type-display">{t("title")}</h1>
        <p className="max-w-prose text-text-muted">
          {t("intro", { n: read.data.total })}
        </p>
      </div>
      <PaymentsTabs current="receipts" caller={gate.caller} />
      {read.data.rows.length === 0 ? (
        <p className="text-text-muted">{t("empty")}</p>
      ) : undefined}
      <ProofQueue
        clubId={gate.caller.clubId}
        rows={read.data.rows}
        currency={currency}
        timeZone={timeZone}
        openProofId={openProofId}
      />
      {pages > 1 ? (
        <nav aria-label={t("pages")} className="flex items-center gap-4">
          {page > 0 ? (
            <Link
              href={`/admin/payments?page=${page}`}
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
              href={`/admin/payments?page=${page + 2}`}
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
