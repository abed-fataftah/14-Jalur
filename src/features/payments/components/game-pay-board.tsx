import type { ReactNode } from "react";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { ReceiptIcon, UploadIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { LetOffButton } from "@/features/cancellations/components/let-off-button";
import { getGameBoard, type BoardRow } from "@/features/payments/queries";
import type { PayState } from "@/features/payments/schemas";
import type { Caller } from "@/lib/auth/caller";
import { getClubSettings } from "@/lib/club";
import { dateWords } from "@/lib/game-time";
import { formatMoney } from "@/lib/money";
import { CashButton } from "./cash-button";
import { PayStateChip } from "./pay-state-chip";
import { PaymentsLive } from "./use-payments-live";

type GamePayBoardProps = {
  readonly caller: Caller;
  readonly gameId: string;
  /** Shown beside the title, such as Remind unpaid (spec 0009). */
  readonly action?: ReactNode;
  /**
   * The game is cancelled: every charge was reversed, so the board lists
   * the people with a link to each one's money (spec 0011, AC-15).
   */
  readonly cancelled?: boolean;
};

/** The rows that get "Paid cash" (AC-23). */
const CASH_STATES: ReadonlySet<PayState> = new Set([
  "unpaid",
  "rejected",
  "proof_sent",
]);

const ACTION =
  "inline-flex min-h-11 items-center gap-2 underline underline-offset-4 hover:text-highlight";

/**
 * The paid and unpaid board of one game (spec 0008, AC-17): the counts and
 * totals, then one row per booking with its state, what it still owes, who
 * paid, the method of the latest payment (or who holds the cash), and quick
 * actions, "Paid cash" among them (AC-23). For the owner
 * and helpers with payments or cash; anyone else sees nothing. The owner
 * game page reads again on the game signal, which every payment write sends.
 */
export async function GamePayBoard({
  caller,
  gameId,
  action,
  cancelled = false,
}: GamePayBoardProps) {
  const board = await getGameBoard(caller, gameId);
  if (!board.ok || caller.kind !== "person") {
    return undefined;
  }
  const [t, tHold, locale, { currency, timeZone }] = await Promise.all([
    getTranslations("payments.board"),
    getTranslations("payments.hold"),
    getLocale(),
    getClubSettings(),
  ]);
  const money = (sen: number) => formatMoney(sen, currency, locale);
  const { counts } = board.data;
  // Booked players, then the late drops of this game (spec 0011, AC-9).
  const booked = board.data.rows.filter(
    (row) => row.droppedLateAt === undefined,
  );
  const dropped = board.data.rows.filter(
    (row) => row.droppedLateAt !== undefined,
  );
  if (cancelled) {
    return (
      <section aria-labelledby="pay-board" className="flex flex-col gap-4">
        <PaymentsLive clubId={caller.clubId} />
        <h2 id="pay-board" className="type-h2">
          {t("title")}
        </h2>
        <p className="text-text-muted">{t("cancelledHelp")}</p>
        {board.data.rows.length === 0 ? (
          <p className="text-text-muted">{t("empty")}</p>
        ) : (
          <ul className="flex flex-col">
            {board.data.rows.map((row) => (
              <li
                key={row.bookingId}
                className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 border-b border-hairline py-2"
              >
                <span className="font-semibold">{row.name}</span>
                {row.memberId === undefined ? undefined : (
                  <Link
                    href={`/admin/players/${row.memberId}/money`}
                    className={ACTION}
                  >
                    {t("moneyOf", { name: row.name })}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  }

  const renderRow = (row: BoardRow) => (
    <li
      key={row.bookingId}
      className="flex flex-col gap-2 border-b border-hairline py-3 md:flex-row md:items-center md:gap-4"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-semibold">{row.name}</span>
          <span className="text-text-muted type-small">
            {t("slot", { slot: row.slotNo })}
          </span>
          {row.noShow ? (
            <Badge variant="neutral">{t("noShow")}</Badge>
          ) : undefined}
          {row.letOffSen !== undefined ? (
            <Badge variant="neutral">{t("letOffChip")}</Badge>
          ) : row.refilledByName === undefined ? (
            <PayStateChip
              state={row.state}
              paidByName={row.paidByName}
              rejectReason={row.rejectReason}
            />
          ) : (
            <span className="text-text-muted type-small">
              {t("refilledBy", { name: row.refilledByName })}
            </span>
          )}
        </span>
        <span className="text-text-muted tabular-nums type-small">
          {[
            row.owedSen > 0
              ? t("owes", { amount: money(row.owedSen) })
              : undefined,
            row.cashWithName === undefined
              ? row.method === undefined
                ? undefined
                : t(`method.${row.method}`)
              : t("cashWith", { name: row.cashWithName }),
          ]
            .filter((part) => part !== undefined)
            .join(" · ")}
        </span>
        {row.holdUntil === undefined ? undefined : (
          <span className="text-warning tabular-nums type-small">
            {tHold("boardEnds", {
              time: dateWords(row.holdUntil, timeZone, locale).time,
            })}
          </span>
        )}
      </div>
      <div className="flex flex-wrap gap-x-4">
        {row.waitingProofId === undefined ? undefined : (
          <Link
            href={`/admin/payments?proof=${row.waitingProofId}`}
            className={ACTION}
          >
            <ReceiptIcon aria-hidden="true" className="size-4" />
            {t("openReceipt", { name: row.name })}
          </Link>
        )}
        {row.canAddReceipt && row.owedSen > 0 ? (
          <Link
            href={`/pay?person=${row.personId}&booking=${row.bookingId}`}
            className={ACTION}
          >
            <UploadIcon aria-hidden="true" className="size-4" />
            {t("addReceipt", { name: row.name })}
          </Link>
        ) : undefined}
        {row.canLetOff ? (
          <LetOffButton
            gameId={gameId}
            bookingId={row.bookingId}
            name={row.name}
          />
        ) : undefined}
        {row.canRecordCash && CASH_STATES.has(row.state) ? (
          <CashButton
            look="link"
            payerPersonId={row.payerPersonId}
            payerName={row.name}
            bookingId={row.bookingId}
            owedSen={row.owedSen}
            currency={currency}
          />
        ) : undefined}
      </div>
    </li>
  );

  return (
    <section aria-labelledby="pay-board" className="flex flex-col gap-4">
      <PaymentsLive clubId={caller.clubId} />
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <h2 id="pay-board" className="type-h2">
          {t("title")}
        </h2>
        {action}
      </div>

      <dl className="grid grid-cols-2 gap-3 md:grid-cols-6">
        {(
          [
            ["paid", counts.paid],
            ["proofSent", counts.proofSent],
            ["unpaid", counts.unpaid],
            ["rejected", counts.rejected],
          ] as const
        ).map(([key, value]) => (
          <div
            key={key}
            className="flex flex-col gap-1 rounded-md bg-surface-2 p-3"
          >
            <dt className="order-2 text-text-muted type-small">
              {t(`count.${key}`)}
            </dt>
            <dd className="order-1 tabular-nums type-h2">{value}</dd>
          </div>
        ))}
        <div className="flex flex-col gap-1 rounded-md bg-surface-2 p-3">
          <dt className="order-2 text-text-muted type-small">
            {t("collected")}
          </dt>
          <dd className="order-1 tabular-nums type-h3">
            {money(board.data.collectedSen)}
          </dd>
        </div>
        <div className="flex flex-col gap-1 rounded-md bg-surface-2 p-3">
          <dt className="order-2 text-text-muted type-small">{t("owed")}</dt>
          <dd className="order-1 tabular-nums type-h3">
            {money(board.data.owedSen)}
          </dd>
        </div>
      </dl>

      {booked.length === 0 ? (
        <p className="text-text-muted">{t("empty")}</p>
      ) : (
        <ul className="flex flex-col">{booked.map(renderRow)}</ul>
      )}

      {dropped.length === 0 ? undefined : (
        <div className="flex flex-col gap-2">
          <h3 className="type-h3">{t("droppedTitle")}</h3>
          <p className="text-text-muted type-small">{t("droppedHelp")}</p>
          <ul className="flex flex-col">{dropped.map(renderRow)}</ul>
        </div>
      )}
    </section>
  );
}
