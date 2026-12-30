import Link from "next/link";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { cn } from "cn";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { dateWords } from "@/lib/game-time";
import { formatMoney } from "@/lib/money";
import { coverParam } from "../lib/states";
import type { Money } from "../queries";
import type { ProofStatus } from "../schemas";
import { CashButton } from "./cash-button";
import { RefundButton } from "./refund-button";
import { PaymentsLive } from "./use-payments-live";
import { WithdrawButton } from "./withdraw-button";

type MoneyViewProps = {
  readonly money: Money;
  readonly clubId: string;
  readonly currency: string;
  readonly timeZone: string;
};

const STATUS_VARIANT: Readonly<
  Record<ProofStatus, "neutral" | "success" | "danger">
> = {
  sent: "neutral",
  approved: "success",
  rejected: "danger",
  withdrawn: "neutral",
};

/**
 * A person's money (spec 0008, AC-19): owed and credit, open charges with
 * a Pay button each, receipts newest first (Withdraw while waiting, Send
 * again when rejected), and payments other people made for them. The same
 * view serves the player at /me/money and an admin with payments over them.
 * Credit never expires; when some of it is real money the view says how to
 * get it back, and an admin sees Refund (spec 0011, AC-22, AC-24).
 */
export async function MoneyView({
  money,
  clubId,
  currency,
  timeZone,
}: MoneyViewProps) {
  const [t, tReason, tStatus, format, locale] = await Promise.all([
    getTranslations("payments.money"),
    getTranslations("payments.reason"),
    getTranslations("payments.proofStatus"),
    getFormatter(),
    getLocale(),
  ]);
  const amount = (sen: number) => formatMoney(sen, currency, locale);
  const when = (startsAt: string | undefined) => {
    if (startsAt === undefined) {
      return undefined;
    }
    const words = dateWords(startsAt, timeZone, locale);
    return t("gameWhen", {
      weekday: words.weekdayShort,
      day: words.day,
      month: words.monthShort,
    });
  };
  // An admin pays and sends again as the player (AC-6).
  // Refund (spec 0011, AC-22): only real money, by a method the viewer holds.
  const canRefund =
    money.refundableSen > 0 &&
    (money.canRefund.transfer || money.canRefund.cash);
  // The pay screen asks for the payments power over the player, which
  // canRefund.transfer carries. A helper with only cash sees this page for
  // cash and refunds (AC-22), so the links to that screen stay hidden.
  const canPay = money.isSelf || money.canRefund.transfer;
  const canAddReceipt = canPay && money.owedSen > 0;
  const asPlayer = money.isSelf ? "" : `person=${money.personId}`;
  const payHref = (query: string) => {
    const parts = [asPlayer, query].filter((part) => part !== "");
    return parts.length === 0 ? "/pay" : `/pay?${parts.join("&")}`;
  };

  return (
    <div className="flex flex-col gap-8">
      <PaymentsLive clubId={clubId} />

      <dl className="grid grid-cols-2 gap-3 md:max-w-xl">
        <div className="flex flex-col gap-1 rounded-md bg-surface-2 p-4">
          <dt className="order-2 text-text-muted type-small">{t("owed")}</dt>
          <dd className="order-1 tabular-nums type-h2 md:type-number">
            {amount(money.owedSen)}
          </dd>
        </div>
        <div className="flex flex-col gap-1 rounded-md bg-surface-2 p-4">
          <dt className="order-2 text-text-muted type-small">{t("credit")}</dt>
          <dd className="order-1 tabular-nums type-h2 md:type-number">
            {amount(money.creditSen)}
          </dd>
        </div>
      </dl>
      {money.isSelf && money.refundableSen > 0 ? (
        <p className="-mt-5 text-text-muted md:max-w-xl">{t("creditNote")}</p>
      ) : undefined}

      {canAddReceipt || money.canRecordCash || canRefund ? (
        <div className="flex flex-wrap gap-3">
          {canAddReceipt ? (
            <Link href={payHref("")} className={cn(buttonVariants())}>
              {money.isSelf
                ? t("payAll")
                : t("addReceiptFor", { name: money.name })}
            </Link>
          ) : undefined}
          {money.canRecordCash ? (
            <CashButton
              look="button"
              payerPersonId={money.personId}
              payerName={money.name}
              owedSen={money.owedSen}
              currency={currency}
            />
          ) : undefined}
          {canRefund ? (
            <RefundButton
              payerPersonId={money.personId}
              payerName={money.name}
              refundableSen={money.refundableSen}
              hasGrant={money.creditSen > money.refundableSen}
              methods={money.canRefund}
              currency={currency}
            />
          ) : undefined}
        </div>
      ) : undefined}

      <section aria-labelledby="money-open" className="flex flex-col gap-2">
        <h2 id="money-open" className="type-h2">
          {t("openTitle")}
        </h2>
        {money.openCharges.length === 0 ? (
          <p className="text-text-muted">{t("openNone")}</p>
        ) : (
          <ul className="flex flex-col">
            {money.openCharges.map((charge) => {
              const game = when(charge.startsAt);
              const label =
                game === undefined
                  ? t("charge.other")
                  : charge.fieldName === undefined
                    ? t("charge.game", { game })
                    : t("charge.gameAt", { game, field: charge.fieldName });
              return (
                <li
                  key={charge.chargeId}
                  className="flex min-h-16 items-center justify-between gap-4 border-b border-hairline py-2"
                >
                  <span className="flex min-w-0 flex-col">
                    <span>{label}</span>
                    {charge.forName === undefined ? undefined : (
                      <span className="text-text-muted type-small">
                        {t("charge.for", { name: charge.forName })}
                      </span>
                    )}
                  </span>
                  <span className="flex flex-none items-center gap-3">
                    <span className="tabular-nums">
                      {amount(charge.openSen)}
                    </span>
                    {canPay ? (
                      <Link
                        href={payHref(
                          charge.bookingActive && charge.bookingId !== undefined
                            ? `booking=${charge.bookingId}`
                            : "",
                        )}
                        className={buttonVariants({
                          variant: "secondary",
                          size: "dense",
                        })}
                        aria-label={t("payOne", { what: label })}
                      >
                        {t("pay")}
                      </Link>
                    ) : undefined}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="money-receipts" className="flex flex-col gap-2">
        <h2 id="money-receipts" className="type-h2">
          {t("receiptsTitle")}
        </h2>
        {money.proofs.length === 0 ? (
          <p className="text-text-muted">{t("receiptsNone")}</p>
        ) : (
          <ul className="flex flex-col">
            {money.proofs.map((proof) => (
              <li
                key={proof.proofId}
                className="flex flex-col gap-2 border-b border-hairline py-3 md:flex-row md:items-center md:justify-between"
              >
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge variant={STATUS_VARIANT[proof.status]}>
                      {tStatus(proof.status)}
                    </Badge>
                    <span className="tabular-nums">
                      {proof.approvedAmountSen === undefined ||
                      proof.approvedAmountSen === proof.claimedAmountSen
                        ? amount(proof.claimedAmountSen)
                        : t("approvedOf", {
                            approved: amount(proof.approvedAmountSen),
                            claimed: amount(proof.claimedAmountSen),
                          })}
                    </span>
                  </span>
                  <span className="text-text-muted type-small">
                    {format.dateTime(new Date(proof.createdAt), {
                      timeZone,
                      day: "numeric",
                      month: "short",
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </span>
                  {proof.rejectReason === undefined ? undefined : (
                    <span className="text-danger type-small">
                      {t("rejectedBecause", {
                        reason: tReason(proof.rejectReason),
                      })}
                    </span>
                  )}
                </span>
                <span className="flex flex-wrap gap-2">
                  {proof.canWithdraw ? (
                    <WithdrawButton
                      proofId={proof.proofId}
                      version={proof.version}
                    />
                  ) : undefined}
                  {canPay && proof.status === "rejected" ? (
                    <Link
                      href={payHref(
                        `cover=${coverParam(proof.targets.map((view) => view.target))}`,
                      )}
                      className={buttonVariants({
                        variant: "secondary",
                        size: "dense",
                      })}
                    >
                      {t("sendAgain")}
                    </Link>
                  ) : undefined}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {money.paidForMe.length === 0 ? undefined : (
        <section aria-labelledby="money-others" className="flex flex-col gap-2">
          <h2 id="money-others" className="type-h2">
            {t("othersTitle")}
          </h2>
          <ul className="flex flex-col">
            {money.paidForMe.map((line, index) => {
              const game = when(line.startsAt);
              return (
                <li
                  key={`${line.at}-${index}`}
                  className="flex min-h-12 items-center border-b border-hairline"
                >
                  {game === undefined
                    ? t("paidForBalance", {
                        name: line.payerName,
                        amount: amount(line.amountSen),
                      })
                    : t("paidFor", {
                        name: line.payerName,
                        amount: amount(line.amountSen),
                        game,
                      })}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
