"use client";

import { useFormatter, useLocale, useTranslations } from "next-intl";
import { BadgeCheckIcon, LandmarkIcon, TriangleAlertIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatMoney } from "@/lib/money";
import type { ProofCheck, ProofRow } from "../queries";

type ProofChecksProps = {
  readonly row: ProofRow;
  readonly currency: string;
  readonly timeZone: string;
  /**
   * Opens the earlier receipt a reuse warning names. Left out in a queue
   * row, which is itself a button.
   */
  readonly onOpenProof: ((proofId: string) => void) | undefined;
};

/**
 * What the reading found on one receipt (spec 0008, AC-45 to AC-47):
 * "Reading…" while it waits, one plain warning per check with its detail,
 * and whether the bank statement confirms the money. A well edited fake
 * passes every reading check, so the bank mark always shows.
 */
export function ProofChecks({
  row,
  currency,
  timeZone,
  onOpenProof,
}: ProofChecksProps) {
  const t = useTranslations("payments.queue");
  const tCheck = useTranslations("payments.checks");
  const format = useFormatter();
  const locale = useLocale();
  const money = (sen: number) => formatMoney(sen, currency, locale);
  const day = (iso: string | undefined) =>
    iso === undefined
      ? ""
      : format.dateTime(new Date(iso), {
          timeZone,
          day: "numeric",
          month: "short",
        });

  const words = (check: ProofCheck): string => {
    const read = row.reading?.amountSen ?? check.readSen;
    switch (check.code) {
      case "amount_differs":
        return tCheck("amount_differs", {
          read: read === undefined ? "" : money(read),
          claimed: money(row.claimedAmountSen),
        });
      case "wrong_account":
        return row.reading?.payeeName === undefined
          ? tCheck("wrong_account_unknown")
          : tCheck("wrong_account", { payee: row.reading.payeeName });
      case "payee_unchecked":
        return tCheck("payee_unchecked");
      case "old_date":
        return row.reading?.paidAt === undefined
          ? tCheck("old_date_unknown")
          : tCheck("old_date", { date: day(row.reading.paidAt) });
      case "unreadable":
        return tCheck("unreadable");
      case "amount_short":
        return tCheck("amount_short", {
          read: money(read ?? 0),
          owed: money(check.owedSen ?? 0),
        });
      case "amount_over":
        return tCheck("amount_over", {
          read: money(read ?? 0),
          owed: money(check.owedSen ?? 0),
          over: money((read ?? 0) - (check.owedSen ?? 0)),
        });
      case "picture_reused":
        return tCheck("picture_reused", {
          date: day(check.otherAt),
          name: check.otherName ?? "",
        });
      case "reference_reused":
        return tCheck("reference_reused", {
          date: day(check.otherAt),
          name: check.otherName ?? "",
        });
      case "no_money_found":
        return tCheck("no_money_found");
    }
  };

  return (
    <span className="flex flex-col gap-2">
      {row.reading?.status === "pending" ? (
        <span className="text-text-muted type-small">{t("reading")}</span>
      ) : undefined}
      {row.checks.length === 0 ? undefined : (
        <span className="sr-only">{t("checksLabel")}</span>
      )}
      {row.checks.map((check, index) => (
        <span
          key={`${check.code}-${index}`}
          className="flex items-start gap-2 text-warning type-small"
        >
          <TriangleAlertIcon
            aria-hidden="true"
            className="mt-0.5 size-4 flex-none"
          />
          <span>
            {words(check)}
            {check.otherProofId !== undefined && onOpenProof !== undefined ? (
              <>
                {" · "}
                <button
                  type="button"
                  onClick={() => onOpenProof(check.otherProofId ?? "")}
                  className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-highlight"
                >
                  {t("openOther")}
                </button>
              </>
            ) : undefined}
          </span>
        </span>
      ))}
      <span>
        {row.bankConfirmed ? (
          <Badge variant="success">
            <BadgeCheckIcon aria-hidden="true" />
            {t("bankConfirmed")}
          </Badge>
        ) : (
          <Badge variant="neutral">
            <LandmarkIcon aria-hidden="true" />
            {t("bankUnchecked")}
          </Badge>
        )}
      </span>
    </span>
  );
}
