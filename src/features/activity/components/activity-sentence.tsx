"use client";

import { useFormatter, useLocale, useTranslations } from "next-intl";
import { formatMoney } from "@/lib/money";
import type { ActivityPerson } from "../queries";
import type { ActivityChange } from "../schemas";

/** Puts a change into one sentence. */
export type SentenceOf = (
  change: ActivityChange | undefined,
  people: readonly ActivityPerson[],
) => string;

/**
 * The one place a recorded change becomes words (spec 0007, AC-4): the
 * action and its shapes, with names read at display time and money shown in
 * the club's currency. A change that can't be shown reads "A change that can
 * not be shown".
 */
export function useActivitySentence(currency: string): SentenceOf {
  const t = useTranslations("activity");
  const tPlayers = useTranslations("players");
  const tReason = useTranslations("payments.reason");
  const format = useFormatter();
  const locale = useLocale();
  const money = (sen: number): string => formatMoney(sen, currency, locale);

  const sentence: SentenceOf = (change, people) => {
    if (change === undefined) {
      return t("unreadable");
    }
    const name = people[0]?.name ?? t("someone");
    const nameOf = (personId: string): string =>
      people.find((person) => person.personId === personId)?.name ??
      t("someone");
    switch (change.action) {
      case "booking_placed":
        return t(
          change.walkUpCreated
            ? "sentence.booking_placed.walkUp"
            : change.fromWaitlist
              ? "sentence.booking_placed.fromWaitlist"
              : "sentence.booking_placed.member",
          { name, slot: change.slotNo },
        );
      case "booking_moved":
        return t("sentence.booking_moved", {
          name,
          from: change.fromSlot,
          to: change.toSlot,
        });
      case "booking_swapped": {
        // The booking's person held slotNo; the other person otherSlotNo.
        const mover = people.find(
          (person) => person.personId !== change.otherPersonId,
        );
        return t("sentence.booking_swapped", {
          name: mover?.name ?? t("someone"),
          slot: change.slotNo,
          other: nameOf(change.otherPersonId),
          otherSlot: change.otherSlotNo,
        });
      }
      case "booking_ended":
        if (change.lateOwesSen !== undefined && change.slotNo !== undefined) {
          return t(
            change.lateByAdmin === true
              ? "sentence.booking_ended.removedLate"
              : "sentence.booking_ended.cancelledLate",
            {
              name,
              slot: change.slotNo,
              amount: money(change.lateOwesSen),
            },
          );
        }
        // An imported row did not keep the spot.
        return change.slotNo === undefined
          ? t(`sentence.booking_ended.${change.status}Game`, { name })
          : t(`sentence.booking_ended.${change.status}`, {
              name,
              slot: change.slotNo,
            });
      case "charge_added":
        return t(`sentence.charge_added.${change.kind}`, {
          name: nameOf(change.personId),
          amount: money(change.amountSen),
        });
      case "charge_reversed":
        return t("sentence.charge_reversed", {
          name: change.personId === undefined ? name : nameOf(change.personId),
          amount: money(change.amountSen),
        });
      case "payment_recorded":
        return change.direction === "out"
          ? t("sentence.payment_recorded.out", {
              name,
              amount: money(change.amountSen),
            })
          : t(`sentence.payment_recorded.${change.method}`, {
              name,
              amount: money(change.amountSen),
            });
      case "payment_reversed":
        return t("sentence.payment_reversed", {
          name,
          amount: money(change.amountSen),
        });
      case "game_created":
        return t(
          change.weekly
            ? "sentence.game_created.weekly"
            : "sentence.game_created.once",
        );
      case "game_updated": {
        // "Changed the price and the start time, moved 2 players and
        // changed the weekly series".
        const lead =
          change.columns.length === 0
            ? t("sentence.game_updated.edited")
            : t("sentence.game_updated.changed", {
                list: format.list(
                  change.columns.map((column) =>
                    t(`sentence.game_updated.column.${column}`),
                  ),
                  { type: "conjunction" },
                ),
              });
        const moved =
          change.moved === 0
            ? ""
            : t("sentence.game_updated.moved", { count: change.moved });
        const repriced =
          change.repriced === undefined
            ? ""
            : t("sentence.game_updated.repriced", { count: change.repriced });
        const toWaitlist =
          change.toWaitlist === 0
            ? ""
            : t("sentence.game_updated.toWaitlist", {
                count: change.toWaitlist,
              });
        const series =
          change.series === undefined
            ? ""
            : t(`sentence.game_updated.series.${change.series}`);
        return `${lead}${repriced}${moved}${toWaitlist}${series}`;
      }
      case "game_cancelled":
        return t(
          change.seriesStopped
            ? "sentence.game_cancelled.seriesStopped"
            : "sentence.game_cancelled.only",
        );
      case "series_stopped":
        return t("sentence.series_stopped");
      case "game_opened":
        return t("sentence.game_opened");
      case "field_added":
        return t("sentence.field_added");
      case "role_changed":
        return t(`sentence.role_changed.${change.role}`, { name });
      case "powers_changed":
        return change.powers.length === 0
          ? t("sentence.powers_changed.none", { name })
          : t("sentence.powers_changed.some", {
              name,
              list: format.list(
                change.powers.map((power) => tPlayers(`powers.${power}`)),
                { type: "conjunction" },
              ),
            });
      case "phone_moved":
        return t("sentence.phone_moved", { name, last4: change.last4 });
      case "people_merged": {
        // While the merge stands, the merged record reads with the kept
        // person's name, so both names match.
        const merged = nameOf(change.mergedPersonId);
        const keep = nameOf(change.keepPersonId);
        return merged === keep
          ? t("sentence.people_merged.same", { keep })
          : t("sentence.people_merged.named", { merged, keep });
      }
      case "merge_undone":
        return t("sentence.merge_undone", {
          first: people[0]?.name ?? t("someone"),
          second: people[1]?.name ?? t("someone"),
        });
      case "member_joined":
        return t(
          change.claimed
            ? "sentence.member_joined.claimed"
            : "sentence.member_joined.new",
          { name },
        );
      case "proof_sent":
        return t(`sentence.proof_sent.${change.method}`, {
          name:
            change.senderPersonId === undefined
              ? name
              : nameOf(change.senderPersonId),
          amount: money(change.amountSen),
        });
      case "proof_withdrawn":
        return t("sentence.proof_withdrawn", { name });
      case "proof_approved": {
        const sender =
          change.senderPersonId === undefined
            ? name
            : nameOf(change.senderPersonId);
        return change.creditSen > 0
          ? t("sentence.proof_approved.credit", {
              name: sender,
              amount: money(change.amountSen),
              credit: money(change.creditSen),
            })
          : t("sentence.proof_approved.plain", {
              name: sender,
              amount: money(change.amountSen),
            });
      }
      case "proof_rejected":
        return t("sentence.proof_rejected", {
          name:
            change.senderPersonId === undefined
              ? name
              : nameOf(change.senderPersonId),
          reason: tReason(change.reason),
        });
      case "payment_settings_changed":
        return t(`sentence.payment_settings_changed.${change.qr}`);
      case "cash_recorded": {
        const values = {
          name: nameOf(change.payerPersonId),
          holder: nameOf(change.receivedByPersonId),
          amount: money(change.amountSen),
        };
        const base = change.withdrewProof
          ? t("sentence.cash_recorded.instead", values)
          : t("sentence.cash_recorded.plain", values);
        return change.creditSen > 0
          ? t("sentence.cash_recorded.credit", {
              sentence: base,
              credit: money(change.creditSen),
            })
          : base;
      }
      case "cash_handed_over":
        return t("sentence.cash_handed_over", {
          name: nameOf(change.fromPersonId),
          amount: money(change.amountSen),
        });
      case "booking_expired":
        return change.lateOwesSen === undefined
          ? t("sentence.booking_expired", { name, slot: change.slotNo })
          : t("sentence.booking_expired_late", {
              name,
              slot: change.slotNo,
              amount: money(change.lateOwesSen),
            });
      case "block_exempt_changed":
        return t(
          change.on
            ? "sentence.block_exempt_changed.on"
            : "sentence.block_exempt_changed.off",
          { name: nameOf(change.personId) },
        );
      case "statement_imported":
        return t("sentence.statement_imported", {
          new: change.newCount,
          matched: change.matchedCount,
        });
      case "notice_retried":
        return t("sentence.notice_retried", { name });
      case "unpaid_reminded":
        return t("sentence.unpaid_reminded", { count: change.count });
      case "notice_settings_changed":
        return t("sentence.notice_settings_changed");
      case "waitlist_joined":
        return t("sentence.waitlist_joined", { name });
      case "handover_offered":
        return t("sentence.handover_offered", {
          name: nameOf(change.toPersonId),
        });
      case "handover_withdrawn":
        return t("sentence.handover_withdrawn");
      case "handover_declined":
        return t("sentence.handover_declined");
      case "handover_accepted":
        return change.amountSen === 0
          ? t("sentence.handover_accepted.free")
          : t("sentence.handover_accepted.paid", {
              amount: money(change.amountSen),
            });
      case "waitlist_left":
        return t(`sentence.waitlist_left.${change.status}`, { name });
      case "waitlist_moved":
        return t("sentence.waitlist_moved", {
          name,
          from: change.fromRank,
          to: change.toRank,
        });
      case "waitlist_removed":
        return t("sentence.waitlist_removed", { name });
      case "waitlist_settings_changed":
        return t("sentence.waitlist_settings_changed", {
          minutes: change.offerMinutes,
          hours: change.rushHours,
        });
      case "late_drop_refilled":
        return t(
          change.cameBack
            ? "sentence.late_drop_refilled.cameBack"
            : "sentence.late_drop_refilled.refilled",
          { name, amount: money(change.amountSen) },
        );
      case "no_show_marked":
        return change.letOffSen !== undefined
          ? t("sentence.no_show_marked.letOff", {
              name,
              amount: money(change.letOffSen),
            })
          : change.owesSen > 0
            ? t("sentence.no_show_marked.owes", {
                name,
                amount: money(change.owesSen),
              })
            : t("sentence.no_show_marked.free", { name });
      case "no_show_cleared":
        return change.restoredSen === undefined
          ? t("sentence.no_show_cleared.plain", { name })
          : t("sentence.no_show_cleared.restored", {
              name,
              amount: money(change.restoredSen),
            });
      case "charge_let_off":
        return t("sentence.charge_let_off", {
          name,
          amount: money(change.amountSen),
        });
      case "game_stopped":
        return t(
          change.previousPriceSen === undefined
            ? "sentence.game_stopped.first"
            : "sentence.game_stopped.again",
          { price: money(change.priceSen), count: change.changedCount },
        );
      case "cancel_settings_changed":
        return t("sentence.cancel_settings_changed", {
          hours: change.cancelHours,
          rule: t(`sentence.lateRule.${change.lateRule}`, {
            percent: change.latePartPercent,
          }),
        });
      case "undo":
        return t("undoOf", { sentence: sentence(change.original, people) });
    }
  };

  return sentence;
}

type ActivitySentenceProps = {
  readonly change: ActivityChange | undefined;
  readonly people: readonly ActivityPerson[];
  /** The club's currency, for money changes. */
  readonly currency: string;
};

/** One recorded change as a sentence. */
export function ActivitySentence({
  change,
  people,
  currency,
}: ActivitySentenceProps) {
  const sentence = useActivitySentence(currency);
  return <>{sentence(change, people)}</>;
}
