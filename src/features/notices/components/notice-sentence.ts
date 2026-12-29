"use client";

import { useLocale, useTranslations } from "next-intl";
import { calendarWords, dateWords } from "@/lib/game-time";
import { formatMoney } from "@/lib/money";
import type {
  GameChangedValues,
  NoticeValues,
  PaymentOverdueValues,
  ReceiptApprovedValues,
} from "@/lib/notify/kinds";

/** Puts a notice into one sentence. */
export type NoticeSentenceOf = (values: NoticeValues | undefined) => string;

type SpotRole = "keeper" | "defender" | "midfielder" | "forward" | "any";

/**
 * The one place a notice becomes words in the app (spec 0009, AC-16): one
 * message per kind, the "for {name}" version for a notice about someone
 * else, money only through formatMoney and times in club time. Values that
 * do not parse read as a plain update line.
 */
export function useNoticeSentence(
  timeZone: string,
  currency: string,
): NoticeSentenceOf {
  const t = useTranslations("notices.sentence");
  const tNotify = useTranslations("notify");
  const tRole = useTranslations("role");
  const tReason = useTranslations("payments.reason");
  const locale = useLocale();

  const when = (iso: string): string => {
    const words = dateWords(iso, timeZone, locale);
    return tNotify("when", {
      weekday: words.weekdayShort,
      day: words.day,
      month: words.monthShort,
      time: words.time,
    });
  };
  const spot = (slot: number, role: SpotRole): string =>
    role === "any"
      ? tNotify("spotAny", { slot })
      : tNotify("spot", { slot, role: tRole(role) });
  const money = (sen: number): string => formatMoney(sen, currency, locale);
  const dayOf = (words: {
    readonly weekdayShort: string;
    readonly day: string;
    readonly monthShort: string;
  }): string =>
    tNotify("day", {
      weekday: words.weekdayShort,
      day: words.day,
      month: words.monthShort,
    });
  const day = (iso: string): string => dayOf(dateWords(iso, timeZone, locale));

  // What a receipt covered, said as the WhatsApp template says it.
  const covered = (v: ReceiptApprovedValues): string => {
    const parts = [
      ...v.covered.map((part) =>
        part.starts_at === null
          ? tNotify("covered.balance", { amount: money(part.amount_sen) })
          : tNotify("covered.game", {
              day: day(part.starts_at),
              amount: money(part.amount_sen),
            }),
      ),
      ...(v.credit_sen > 0
        ? [tNotify("covered.credit", { amount: money(v.credit_sen) })]
        : []),
    ];
    return parts.length === 0
      ? tNotify("covered.nothing")
      : parts.join(tNotify("covered.separator"));
  };
  const games = (list: PaymentOverdueValues["games"]): string =>
    list
      .map((game) =>
        tNotify("gameAmount", {
          day: day(game.starts_at),
          amount: money(game.amount_sen),
        }),
      )
      .join(tNotify("covered.separator"));

  const changes = (v: GameChangedValues): string =>
    [
      v.before.starts_at !== undefined && v.after.starts_at !== undefined
        ? tNotify("change.kickoff", {
            before: when(v.before.starts_at),
            after: when(v.after.starts_at),
          })
        : undefined,
      v.before.field_name !== undefined && v.after.field_name !== undefined
        ? tNotify("change.field", {
            before: v.before.field_name,
            after: v.after.field_name,
          })
        : undefined,
      v.before.price_sen !== undefined && v.after.price_sen !== undefined
        ? tNotify("change.price", {
            before: money(v.before.price_sen),
            after: money(v.after.price_sen),
          })
        : undefined,
    ]
      .filter((part) => part !== undefined)
      .join(tNotify("change.separator"));

  return (values) => {
    if (values === undefined) {
      return t("other");
    }
    switch (values.kind) {
      case "booking_received": {
        const v = values.values;
        const place = {
          spot: spot(v.slot_no, v.slot_role),
          when: when(v.starts_at),
          field: v.field_name,
        };
        const booked =
          v.about_name !== undefined
            ? t("booking_received.other", { ...place, name: v.about_name })
            : v.booked_by_admin
              ? t("booking_received.selfByAdmin", place)
              : t("booking_received.self", place);
        if (!v.payable) {
          return booked;
        }
        const toPay = t("toPay", { amount: money(v.price_sen) });
        const payBy =
          v.hold_until === null
            ? undefined
            : t("payBy", {
                time: dateWords(v.hold_until, timeZone, locale).time,
              });
        return [booked, toPay, payBy].filter(Boolean).join(" ");
      }
      case "booking_moved": {
        const v = values.values;
        const words = {
          from: spot(v.from_slot_no, v.from_slot_role),
          to: spot(v.to_slot_no, v.to_slot_role),
          when: when(v.starts_at),
          field: v.field_name,
        };
        return v.about_name === undefined
          ? t("booking_moved.self", words)
          : t("booking_moved.other", { ...words, name: v.about_name });
      }
      case "booking_removed":
      case "waitlist_withdrawn":
      case "waitlist_removed":
      case "waitlist_not_filled":
      case "game_cancelled": {
        const v = values.values;
        const words = { when: when(v.starts_at), field: v.field_name };
        const main =
          v.about_name === undefined
            ? t(`${values.kind}.self`, words)
            : t(`${values.kind}.other`, { ...words, name: v.about_name });
        // Spec 0011: what a cancel gave back, what a late removal owes.
        const moneyLine =
          values.kind === "game_cancelled" && (v.credit_sen ?? 0) > 0
            ? t("creditBack", { amount: money(v.credit_sen ?? 0) })
            : values.kind === "booking_removed" && (v.owes_sen ?? 0) > 0
              ? t("stillOwed", { amount: money(v.owes_sen ?? 0) })
              : undefined;
        return moneyLine === undefined ? main : `${main} ${moneyLine}`;
      }
      case "game_changed": {
        const v = values.values;
        // Players know the game by the kickoff it had before the change.
        const words = {
          when: when(v.before.starts_at ?? v.starts_at),
          changes: changes(v),
        };
        return v.about_name === undefined
          ? t("game_changed.self", words)
          : t("game_changed.other", { ...words, name: v.about_name });
      }
      case "game_reminder": {
        const v = values.values;
        const words = {
          when: when(v.starts_at),
          field: v.field_name,
          spot: spot(v.slot_no, v.slot_role),
        };
        return v.about_name === undefined
          ? t("game_reminder.self", words)
          : t("game_reminder.other", { ...words, name: v.about_name });
      }
      case "next_game_open": {
        const v = values.values;
        const words = {
          when: when(v.starts_at),
          field: v.field_name,
          price: money(v.price_sen),
        };
        return v.about_name === undefined
          ? t("next_game_open.self", words)
          : t("next_game_open.other", { ...words, name: v.about_name });
      }
      case "receipt_approved": {
        const v = values.values;
        const words = {
          amount: money(v.amount_received_sen),
          covered: covered(v),
        };
        if (v.paid_by_name !== undefined) {
          return v.about_name === undefined
            ? t("receipt_approved.paidBy", { ...words, payer: v.paid_by_name })
            : t("receipt_approved.paidByOther", {
                ...words,
                payer: v.paid_by_name,
                name: v.about_name,
              });
        }
        return v.about_name === undefined
          ? t("receipt_approved.self", words)
          : t("receipt_approved.other", { ...words, name: v.about_name });
      }
      case "receipt_rejected": {
        const v = values.values;
        const words = {
          amount: money(v.amount_claimed_sen),
          reason: tReason(v.reason),
        };
        return v.about_name === undefined
          ? t("receipt_rejected.self", words)
          : t("receipt_rejected.other", { ...words, name: v.about_name });
      }
      case "hold_expired": {
        const v = values.values;
        const words = { when: when(v.starts_at), field: v.field_name };
        return v.about_name === undefined
          ? t("hold_expired.self", words)
          : t("hold_expired.other", { ...words, name: v.about_name });
      }
      case "payment_overdue": {
        const v = values.values;
        const words = { total: money(v.total_sen), games: games(v.games) };
        const owed =
          v.about_name === undefined
            ? t("payment_overdue.self", words)
            : t("payment_overdue.other", { ...words, name: v.about_name });
        return v.blocked ? [owed, t("blocked")].join(" ") : owed;
      }
      case "block_warning": {
        const v = values.values;
        const words = {
          total: money(v.total_sen),
          games: games(v.games),
          day: dayOf(calendarWords(v.block_on, locale)),
        };
        return v.about_name === undefined
          ? t("block_warning.self", words)
          : t("block_warning.other", { ...words, name: v.about_name });
      }
      case "unpaid_reminder": {
        const v = values.values;
        const words = {
          amount: money(v.amount_sen),
          when: when(v.starts_at),
          field: v.field_name,
        };
        return v.about_name === undefined
          ? t("unpaid_reminder.self", words)
          : t("unpaid_reminder.other", { ...words, name: v.about_name });
      }
      case "waitlist_offer": {
        const v = values.values;
        const words = {
          spot: spot(v.slot_no, v.slot_role),
          when: when(v.starts_at),
          field: v.field_name,
          price: money(v.price_sen),
          until: when(v.expires_at),
        };
        return v.about_name === undefined
          ? t("waitlist_offer.self", words)
          : t("waitlist_offer.other", { ...words, name: v.about_name });
      }
      case "waitlist_rush": {
        const v = values.values;
        const words = {
          when: when(v.starts_at),
          field: v.field_name,
          price: money(v.price_sen),
        };
        return v.about_name === undefined
          ? t("waitlist_rush.self", words)
          : t("waitlist_rush.other", { ...words, name: v.about_name });
      }
      case "handover_offered": {
        const v = values.values;
        const words = {
          from: v.from_name,
          when: when(v.starts_at),
          field: v.field_name,
          price: money(v.price_sen),
        };
        return v.about_name === undefined
          ? t("handover_offered.self", words)
          : t("handover_offered.other", { ...words, name: v.about_name });
      }
      case "late_drop_refilled": {
        const v = values.values;
        const words = { when: when(v.starts_at), amount: money(v.amount_sen) };
        return v.about_name === undefined
          ? t("late_drop_refilled.self", words)
          : t("late_drop_refilled.other", { ...words, name: v.about_name });
      }
      case "no_show_marked": {
        const v = values.values;
        const words = { when: when(v.starts_at), field: v.field_name };
        const main =
          v.about_name === undefined
            ? t("no_show_marked.self", words)
            : t("no_show_marked.other", { ...words, name: v.about_name });
        return v.owes_sen > 0
          ? `${main} ${t("stillOwed", { amount: money(v.owes_sen) })}`
          : `${main} ${t("nothingOwed")}`;
      }
      case "game_stopped": {
        const v = values.values;
        const words = { when: when(v.starts_at), price: money(v.price_sen) };
        const main =
          v.about_name === undefined
            ? t("game_stopped.self", words)
            : t("game_stopped.other", { ...words, name: v.about_name });
        return v.credit_sen > 0
          ? `${main} ${t("creditBack", { amount: money(v.credit_sen) })}`
          : main;
      }
      case "refund_sent": {
        const v = values.values;
        const words = {
          amount: money(v.amount_sen),
          method: tNotify(`refundMethod.${v.method}`),
        };
        return v.about_name === undefined
          ? t("refund_sent.self", words)
          : t("refund_sent.other", { ...words, name: v.about_name });
      }
      case "moved_to_waitlist": {
        const v = values.values;
        const words = {
          when: when(v.starts_at),
          field: v.field_name,
          rank: v.rank,
        };
        return v.about_name === undefined
          ? t("moved_to_waitlist.self", words)
          : t("moved_to_waitlist.other", { ...words, name: v.about_name });
      }
      case "late_drop": {
        const v = values.values;
        const main = t("late_drop.main", {
          name: v.person_name,
          when: when(v.starts_at),
        });
        return v.owes_sen > 0
          ? `${main} ${t(`late_drop.owes.${v.rule}`, { amount: money(v.owes_sen) })}`
          : main;
      }
      case "handover_answered": {
        const v = values.values;
        const words = { to: v.to_name, when: when(v.starts_at) };
        const answer = v.accepted ? "accepted" : "declined";
        return v.about_name === undefined
          ? t(`handover_answered.${answer}.self`, words)
          : t(`handover_answered.${answer}.other`, {
              ...words,
              name: v.about_name,
            });
      }
    }
  };
}
