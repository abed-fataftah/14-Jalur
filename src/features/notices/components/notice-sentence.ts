"use client";

import { useLocale, useTranslations } from "next-intl";
import { dateWords } from "@/lib/game-time";
import { formatMoney } from "@/lib/money";
import type { GameChangedValues, NoticeValues } from "@/lib/notify/kinds";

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
    if (values === undefined || values.kind === "other") {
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
      case "game_cancelled": {
        const v = values.values;
        const words = { when: when(v.starts_at), field: v.field_name };
        return v.about_name === undefined
          ? t(`${values.kind}.self`, words)
          : t(`${values.kind}.other`, { ...words, name: v.about_name });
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
    }
  };
}
