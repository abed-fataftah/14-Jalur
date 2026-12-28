"use client";

import { useEffect, useId, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import {
  ExternalLinkIcon,
  ImageOffIcon,
  BanknoteIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";
import { ResponsiveSheet } from "@/components/responsive-sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { dateWords } from "@/lib/game-time";
import { formatMoney, ringgitToSen, senToRinggitText } from "@/lib/money";
import { approveProof, loadProofDetail, rejectProof } from "../actions";
import { approvalParts, targetKey } from "../lib/states";
import type {
  ProofDetail,
  ProofQueue as QueueData,
  ProofRow,
  TargetView,
} from "../queries";
import { REJECT_REASONS, type RejectReason } from "../schemas";
import { ApproveAll } from "./approve-all";
import { CashForm } from "./cash-form";
import { ProofChecks } from "./proof-checks";
import { usePaymentsLive } from "./use-payments-live";

type ProofQueueProps = {
  readonly clubId: string;
  /** Matches and one page of "Needs a look" (AC-47). */
  readonly queue: QueueData;
  readonly currency: string;
  readonly timeZone: string;
  /** A receipt to open at once (from the game board's "Open receipt"). */
  readonly openProofId: string | undefined;
};

/** The words of a game time, for "covers" lines. */
function useGameWhen(
  timeZone: string,
): (startsAt: string | undefined) => string | undefined {
  const t = useTranslations("payments");
  const locale = useLocale();
  return (startsAt) => {
    if (startsAt === undefined) {
      return undefined;
    }
    const words = dateWords(startsAt, timeZone, locale);
    return t("pay.gameWhen", {
      weekday: words.weekdayShort,
      day: words.day,
      month: words.monthShort,
      time: words.time,
    });
  };
}

/** One "covers" line: who or which game, and what it owes now. */
function useCoverLine(
  currency: string,
  timeZone: string,
): (view: TargetView, senderName: string) => string {
  const t = useTranslations("payments.queue");
  const locale = useLocale();
  const when = useGameWhen(timeZone);
  return (view, senderName) => {
    const owes = formatMoney(view.owedSen, currency, locale);
    switch (view.target.kind) {
      case "booking":
        return t("covers.booking", {
          name: view.name ?? senderName,
          game: when(view.startsAt) ?? "",
          owes,
        });
      case "person":
        return t("covers.person", { name: view.name ?? "", owes });
      case "balance":
        return t("covers.balance", { name: senderName, owes });
    }
  };
}

/**
 * The receipts queue (spec 0008, AC-9, AC-47): every waiting receipt of the
 * club, oldest first, in two piles. Matches read clean and are approved
 * together with "Approve all"; "Needs a look" holds the rest. Opening a
 * row shows the picture large, what the app read, the sender's last 5
 * receipts, and Approve and Reject. The page reads again on the payments
 * signal, so a receipt another admin decided leaves the list and one that
 * reads clean moves to Matches by itself.
 */
export function ProofQueue({
  clubId,
  queue,
  currency,
  timeZone,
  openProofId,
}: ProofQueueProps) {
  usePaymentsLive(clubId);
  const t = useTranslations("payments.queue");
  const ids = { matches: useId(), look: useId() };
  const [open, setOpen] = useState<string | undefined>(openProofId);
  const list = (rows: readonly ProofRow[]) => (
    <ul className="flex flex-col gap-3">
      {rows.map((row) => (
        <li key={row.proofId}>
          <ProofListRow
            row={row}
            currency={currency}
            timeZone={timeZone}
            onOpen={() => setOpen(row.proofId)}
          />
        </li>
      ))}
    </ul>
  );

  return (
    <>
      <section aria-labelledby={ids.matches} className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 id={ids.matches} className="type-h2">
            {t("matchesTitle")}
          </h2>
          <p className="max-w-prose text-text-muted type-small">
            {t("matchesHint")}
          </p>
        </div>
        <ApproveAll
          matches={queue.matches}
          totalSen={queue.matchesSen}
          confirmed={queue.matchesConfirmed}
          currency={currency}
        />
        {queue.matches.length === 0 ? (
          <p className="text-text-muted">{t("matchesEmpty")}</p>
        ) : (
          list(queue.matches)
        )}
      </section>

      <section aria-labelledby={ids.look} className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 id={ids.look} className="type-h2">
            {t("lookTitle")}
          </h2>
          <p className="max-w-prose text-text-muted type-small">
            {t("lookHint")}
          </p>
        </div>
        {queue.total === 0 ? (
          <p className="text-text-muted">{t("lookEmpty")}</p>
        ) : (
          list(queue.rows)
        )}
      </section>

      {open === undefined ? undefined : (
        <ProofSheet
          key={open}
          proofId={open}
          currency={currency}
          timeZone={timeZone}
          onClose={() => setOpen(undefined)}
          onOpenProof={setOpen}
        />
      )}
    </>
  );
}

type ProofListRowProps = {
  readonly row: ProofRow;
  readonly currency: string;
  readonly timeZone: string;
  readonly onOpen: () => void;
};

/** One receipt in either pile: who, how much, what it covers, what was read. */
function ProofListRow({ row, currency, timeZone, onOpen }: ProofListRowProps) {
  const t = useTranslations("payments.queue");
  const format = useFormatter();
  const locale = useLocale();
  const coverLine = useCoverLine(currency, timeZone);

  return (
    <>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full items-start gap-4 rounded-lg border border-hairline bg-surface-1 p-4 text-left transition-colors duration-(--dur-fast-2) ease-(--ease-standard) hover:bg-surface-2"
        aria-label={t("open", {
          name: row.senderName,
          amount: formatMoney(row.claimedAmountSen, currency, locale),
        })}
      >
        {row.imageUrl === undefined ? (
          <span className="flex size-16 flex-none items-center justify-center rounded-sm bg-surface-2">
            <ImageOffIcon
              aria-hidden="true"
              className="size-6 text-text-muted"
            />
          </span>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={row.imageUrl}
            alt=""
            className="size-16 flex-none rounded-sm bg-surface-2 object-cover"
          />
        )}
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="font-semibold">
              {row.last4 === undefined
                ? row.senderName
                : t("sender", { name: row.senderName, last4: row.last4 })}
            </span>
            <span className="font-semibold tabular-nums">
              {formatMoney(row.claimedAmountSen, currency, locale)}
            </span>
          </span>
          <span className="text-text-muted type-small">
            {t("meta", {
              method: t(`method.${row.method}`),
              when: format.dateTime(new Date(row.createdAt), {
                timeZone,
                day: "numeric",
                month: "short",
                hour: "numeric",
                minute: "2-digit",
              }),
            })}
          </span>
          <span className="flex flex-col type-small">
            {row.targets.map((view) => (
              <span key={targetKey(view.target)}>
                {coverLine(view, row.senderName)}
              </span>
            ))}
          </span>
          {row.reading?.amountSen === undefined ||
          row.reading.amountSen === row.claimedAmountSen ? undefined : (
            <span className="tabular-nums type-small">
              {t("readAmount", {
                amount: formatMoney(row.reading.amountSen, currency, locale),
              })}
            </span>
          )}
          {row.canDecide ? undefined : (
            <span className="text-warning type-small">{t("own")}</span>
          )}
          <ProofChecks
            row={row}
            currency={currency}
            timeZone={timeZone}
            onOpenProof={undefined}
          />
        </span>
      </button>
    </>
  );
}

type ProofSheetProps = {
  readonly proofId: string;
  readonly currency: string;
  readonly timeZone: string;
  readonly onClose: () => void;
  /** Opens another receipt in its place (a reuse warning's link). */
  readonly onOpenProof: (proofId: string) => void;
};

type Load =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "ready"; readonly detail: ProofDetail };

/**
 * One receipt, opened from the queue (AC-9 to AC-13). Mounted per receipt,
 * so each opening gets fresh request ids that Retry reuses.
 */
function ProofSheet({
  proofId,
  currency,
  timeZone,
  onClose,
  onOpenProof,
}: ProofSheetProps) {
  const t = useTranslations("payments.queue");
  const tAll = useTranslations();
  const tReason = useTranslations("payments.reason");
  const tStatus = useTranslations("payments.proofStatus");
  const tCash = useTranslations("payments.cash");
  const format = useFormatter();
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const coverLine = useCoverLine(currency, timeZone);
  const when = useGameWhen(timeZone);
  const ids = {
    amount: useId(),
    amountError: useId(),
    reasons: useId(),
    cash: useId(),
  };
  const money = (sen: number) => formatMoney(sen, currency, locale);

  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [approveId] = useState(() => crypto.randomUUID());
  const [rejectId] = useState(() => crypto.randomUUID());
  const [amount, setAmount] = useState("");
  const [amountError, setAmountError] = useState<string | undefined>(undefined);
  const [reason, setReason] = useState<RejectReason | undefined>(undefined);
  const [zoomed, setZoomed] = useState(false);
  const [busy, setBusy] = useState<"approve" | "reject" | undefined>(undefined);
  const [refusal, setRefusal] = useState<string | undefined>(undefined);
  const [cashOpen, setCashOpen] = useState(false);

  useEffect(() => {
    let live = true;
    void loadProofDetail({ proofId }).then((result) => {
      if (!live) {
        return;
      }
      if (result.ok) {
        setLoad({ kind: "ready", detail: result.data });
        setAmount(senToRinggitText(result.data.claimedAmountSen));
      } else {
        setLoad({ kind: "failed", message: tAll(result.messageKey) });
      }
    });
    return () => {
      live = false;
    };
  }, [proofId, tAll]);

  const close = () => {
    // Drop ?proof= so a reload does not open it again.
    router.replace(pathname, { scroll: false });
    onClose();
  };

  const settle = (message: string) => {
    toast.success(message);
    router.refresh();
    close();
  };

  const approve = async (detail: ProofDetail) => {
    const parsed = ringgitToSen(amount);
    if (!parsed.ok || parsed.sen < 1) {
      setAmountError(t("amountInvalid"));
      return;
    }
    setAmountError(undefined);
    setRefusal(undefined);
    setBusy("approve");
    const result = await approveProof({
      requestId: approveId,
      proofId: detail.proofId,
      version: detail.version,
      amountSen: parsed.sen,
    });
    setBusy(undefined);
    if (!result.ok) {
      setRefusal(
        result.error === "proof_changed"
          ? t("changed")
          : tAll(result.messageKey),
      );
      if (result.error === "proof_changed") {
        router.refresh();
      }
      return;
    }
    const parts = approvalParts(result.data.allocated).map((part) =>
      part.startsAt === undefined
        ? t("approved.balance", {
            amount: money(part.amountSen),
            name: part.name ?? "",
          })
        : t("approved.game", {
            amount: money(part.amountSen),
            name: part.name ?? "",
            game: when(part.startsAt) ?? "",
          }),
    );
    const credit =
      result.data.creditSen > 0
        ? [
            t("approved.credit", {
              amount: money(result.data.creditSen),
              name: result.data.senderName ?? detail.senderName,
            }),
          ]
        : [];
    const all = [...parts, ...credit];
    settle(
      all.length === 0
        ? t("approved.plain")
        : format.list(all, { type: "conjunction" }),
    );
  };

  const reject = async (detail: ProofDetail) => {
    if (reason === undefined) {
      setRefusal(t("reasonRequired"));
      return;
    }
    setRefusal(undefined);
    setBusy("reject");
    const result = await rejectProof({
      requestId: rejectId,
      proofId: detail.proofId,
      version: detail.version,
      reason,
    });
    setBusy(undefined);
    if (!result.ok) {
      setRefusal(
        result.error === "proof_changed"
          ? t("changed")
          : tAll(result.messageKey),
      );
      if (result.error === "proof_changed") {
        router.refresh();
      }
      return;
    }
    settle(t("rejected", { name: detail.senderName, reason: tReason(reason) }));
  };

  return (
    <ResponsiveSheet
      open
      onOpenChange={(next) => {
        if (!next) {
          close();
        }
      }}
      title={t("detailTitle")}
    >
      {load.kind === "loading" ? (
        <p role="status" className="text-text-muted">
          {t("loading")}
        </p>
      ) : load.kind === "failed" ? (
        <p role="alert" className="text-danger">
          {load.message}
        </p>
      ) : (
        <div className="flex max-h-[75vh] flex-col gap-5 overflow-y-auto">
          {/* The picture, large, with zoom. */}
          {load.detail.imageUrl === undefined ? (
            <p className="text-text-muted">{t("noPicture")}</p>
          ) : (
            <div className="flex flex-col gap-2">
              <div
                className={cn(
                  "rounded-md border border-hairline bg-surface-2",
                  zoomed ? "max-h-[60vh] overflow-auto" : "overflow-hidden",
                )}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={load.detail.imageUrl}
                  alt={t("pictureAlt", { name: load.detail.senderName })}
                  className={cn(
                    zoomed
                      ? "max-w-none"
                      : "max-h-[32vh] w-full object-contain",
                  )}
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="dense"
                  aria-pressed={zoomed}
                  onClick={() => setZoomed((value) => !value)}
                >
                  {zoomed ? (
                    <ZoomOutIcon aria-hidden="true" />
                  ) : (
                    <ZoomInIcon aria-hidden="true" />
                  )}
                  {zoomed ? t("zoomOut") : t("zoomIn")}
                </Button>
                <a
                  href={load.detail.imageUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center gap-2 underline underline-offset-4 hover:text-highlight"
                >
                  <ExternalLinkIcon aria-hidden="true" className="size-4" />
                  {t("fullSize")}
                </a>
              </div>
            </div>
          )}

          {/* Who, how much, what it covers. */}
          <dl className="flex flex-col gap-1">
            <div className="flex justify-between gap-4">
              <dt className="text-text-muted">{t("from")}</dt>
              <dd className="text-right font-semibold">
                {load.detail.last4 === undefined
                  ? load.detail.senderName
                  : t("sender", {
                      name: load.detail.senderName,
                      last4: load.detail.last4,
                    })}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-text-muted">{t("claimed")}</dt>
              <dd className="text-right tabular-nums">
                {money(load.detail.claimedAmountSen)} ·{" "}
                {t(`method.${load.detail.method}`)}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-text-muted">{t("sentAt")}</dt>
              <dd className="text-right">
                {format.dateTime(new Date(load.detail.createdAt), {
                  timeZone,
                  day: "numeric",
                  month: "short",
                  hour: "numeric",
                  minute: "2-digit",
                })}
              </dd>
            </div>
          </dl>
          <ReadingBlock
            detail={load.detail}
            currency={currency}
            timeZone={timeZone}
            onOpenProof={onOpenProof}
          />
          <div className="flex flex-col gap-1">
            <h3 className="type-label">{t("coversTitle")}</h3>
            <ul className="flex flex-col type-small">
              {load.detail.targets.map((view) => (
                <li key={targetKey(view.target)}>
                  {coverLine(view, load.detail.senderName)}
                </li>
              ))}
            </ul>
          </div>

          {/* The sender's last receipts. */}
          <div className="flex flex-col gap-1">
            <h3 className="type-label">{t("recentTitle")}</h3>
            {load.detail.recent.length === 0 ? (
              <p className="text-text-muted type-small">{t("recentNone")}</p>
            ) : (
              <ul className="flex flex-col type-small">
                {load.detail.recent.map((item) => (
                  <li key={item.proofId} className="flex justify-between gap-4">
                    <span>
                      {item.rejectReason === undefined
                        ? tStatus(item.status)
                        : t("recentRejected", {
                            reason: tReason(item.rejectReason),
                          })}
                    </span>
                    <span className="text-text-muted tabular-nums">
                      {money(item.approvedAmountSen ?? item.claimedAmountSen)} ·{" "}
                      {format.dateTime(new Date(item.createdAt), {
                        timeZone,
                        day: "numeric",
                        month: "short",
                        hour: "numeric",
                        minute: "2-digit",
                      })}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {load.detail.canDecide ? undefined : (
            <p role="status" className="text-warning">
              {t("own")}
            </p>
          )}

          {refusal === undefined ? undefined : (
            <p role="alert" className="text-danger">
              {refusal}
            </p>
          )}

          {/* Approve with the amount received. */}
          <div className="flex flex-col gap-2 border-t border-hairline pt-4">
            <label htmlFor={ids.amount} className="type-label">
              {t("received")}
            </label>
            <div className="flex flex-wrap items-start gap-3">
              <Input
                id={ids.amount}
                inputMode="decimal"
                value={amount}
                disabled={!load.detail.canDecide || busy !== undefined}
                aria-invalid={amountError !== undefined}
                aria-describedby={
                  amountError === undefined ? undefined : ids.amountError
                }
                onChange={(event) => setAmount(event.target.value)}
                className="max-w-40 tabular-nums"
              />
              <Button
                type="button"
                disabled={!load.detail.canDecide}
                data-loading={busy === "approve" ? "" : undefined}
                aria-busy={busy === "approve"}
                onClick={() => void approve(load.detail)}
              >
                {busy === "approve" ? t("approving") : t("approve")}
              </Button>
            </div>
            {amountError === undefined ? undefined : (
              <p id={ids.amountError} className="text-danger type-small">
                {amountError}
              </p>
            )}
          </div>

          {/* Reject with a reason from the fixed list. */}
          <fieldset
            className="flex flex-col gap-2 border-t border-hairline pt-4"
            disabled={!load.detail.canDecide || busy !== undefined}
          >
            <legend id={ids.reasons} className="type-label">
              {t("rejectTitle")}
            </legend>
            <div className="flex flex-col">
              {REJECT_REASONS.map((item) => (
                <label key={item} className="flex min-h-11 items-center gap-3">
                  <input
                    type="radio"
                    name={`reason-${proofId}`}
                    value={item}
                    checked={reason === item}
                    onChange={() => setReason(item)}
                    className="size-5 accent-highlight"
                  />
                  {tReason(item)}
                </label>
              ))}
            </div>
            <Button
              type="button"
              variant="danger"
              className="self-start"
              data-loading={busy === "reject" ? "" : undefined}
              aria-busy={busy === "reject"}
              onClick={() => void reject(load.detail)}
            >
              {busy === "reject" ? t("rejecting") : t("reject")}
            </Button>
          </fieldset>

          {/* Paid cash instead (AC-24): the cash covers what the receipt
              names, and the receipt closes as withdrawn. */}
          {load.detail.canCashInstead ? (
            <section
              aria-labelledby={ids.cash}
              className="flex flex-col gap-3 border-t border-hairline pt-4"
            >
              <h3 id={ids.cash} className="type-label">
                {tCash("instead")}
              </h3>
              <p className="text-text-muted type-small">
                {tCash("insteadHint")}
              </p>
              {cashOpen ? (
                <CashForm
                  payerPersonId={load.detail.senderPersonId}
                  payerName={load.detail.senderName}
                  proofId={load.detail.proofId}
                  owedSen={load.detail.claimedAmountSen}
                  currency={currency}
                  onSaved={settle}
                  onStale={() => router.refresh()}
                />
              ) : (
                <Button
                  type="button"
                  variant="secondary"
                  className="self-start"
                  disabled={busy !== undefined}
                  aria-expanded={false}
                  onClick={() => setCashOpen(true)}
                >
                  <BanknoteIcon aria-hidden="true" />
                  {tCash("instead")}
                </Button>
              )}
            </section>
          ) : undefined}
        </div>
      )}
    </ResponsiveSheet>
  );
}

type ReadingBlockProps = {
  readonly detail: ProofDetail;
  readonly currency: string;
  readonly timeZone: string;
  readonly onOpenProof: (proofId: string) => void;
};

/**
 * What the app read from the picture (AC-43), its warnings (AC-45, AC-46)
 * and the bank mark (AC-47). The reader only adds warnings: the decision
 * stays with the person looking.
 */
function ReadingBlock({
  detail,
  currency,
  timeZone,
  onOpenProof,
}: ReadingBlockProps) {
  const t = useTranslations("payments.queue");
  const format = useFormatter();
  const locale = useLocale();
  const titleId = useId();
  const reading = detail.reading;
  const shown = (value: string | undefined) => value ?? t("readNone");

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-2">
      <h3 id={titleId} className="type-label">
        {t("readTitle")}
      </h3>
      {reading === undefined || reading.status === "pending" ? (
        <p className="text-text-muted type-small">{t("readPending")}</p>
      ) : reading.status === "failed" ? (
        <p className="text-text-muted type-small">{t("readFailed")}</p>
      ) : (
        <dl className="flex flex-col gap-1 type-small">
          <div className="flex justify-between gap-4">
            <dt className="text-text-muted">{t("readAmountLabel")}</dt>
            <dd className="text-right tabular-nums">
              {reading.amountSen === undefined
                ? t("readNone")
                : formatMoney(reading.amountSen, currency, locale)}
            </dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-text-muted">{t("readPaidAt")}</dt>
            <dd className="text-right">
              {reading.paidAt === undefined
                ? t("readNone")
                : format.dateTime(new Date(reading.paidAt), {
                    timeZone,
                    day: "numeric",
                    month: "short",
                    year: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  })}
            </dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-text-muted">{t("readReference")}</dt>
            <dd className="text-right break-all">
              {shown(reading.referenceId)}
            </dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-text-muted">{t("readPayee")}</dt>
            <dd className="text-right">{shown(reading.payeeName)}</dd>
          </div>
        </dl>
      )}
      <ProofChecks
        row={detail}
        currency={currency}
        timeZone={timeZone}
        onOpenProof={onOpenProof}
      />
    </section>
  );
}
