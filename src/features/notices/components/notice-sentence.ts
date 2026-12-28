"use client";

import { useLocale, useTranslations } from "next-intl";
import { dateWords } from "@/lib/game-time";
import { formatMoney } from "@/lib/money";
import type { NoticeValues } from "@/lib/notify/kinds";

/** Puts a notice into one sentence. */
export type NoticeSentenceOf = (values: NoticeValues | undefined) => string;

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

  return (values) => {
    if (values === undefined || values.kind === "other") {
      return t("other");
    }
    const v = values.values;
    const words = dateWords(v.starts_at, timeZone, locale);
    const when = tNotify("when", {
      weekday: words.weekdayShort,
      day: words.day,
      month: words.monthShort,
      time: words.time,
    });
    const spot =
      v.slot_role === "any"
        ? tNotify("spotAny", { slot: v.slot_no })
        : tNotify("spot", { slot: v.slot_no, role: tRole(v.slot_role) });
    const place = { spot, when, field: v.field_name };
    const booked =
      v.about_name !== undefined
        ? t("booking_received.other", { ...place, name: v.about_name })
        : v.booked_by_admin
          ? t("booking_received.selfByAdmin", place)
          : t("booking_received.self", place);
    if (!v.payable) {
      return booked;
    }
    const toPay = t("toPay", {
      amount: formatMoney(v.price_sen, currency, locale),
    });
    const payBy =
      v.hold_until === null
        ? undefined
        : t("payBy", {
            time: dateWords(v.hold_until, timeZone, locale).time,
          });
    return [booked, toPay, payBy].filter(Boolean).join(" ");
  };
}
