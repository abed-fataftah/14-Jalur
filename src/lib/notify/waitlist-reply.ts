import { createHash } from "node:crypto";
import { createTranslator } from "next-intl";
import { z } from "zod";
import messages from "../../../messages/en.json" with { type: "json" };
import { dateWords } from "@/lib/game-time";
import { bookingReceivedValuesSchema } from "./kinds";
import { siteLink } from "./links";
import { wordsFor } from "./templates";

/** A tap on one of the two buttons of an offer or rush message (spec 0010, AC-12). */
export type WaitlistButton = {
  readonly answer: "yes" | "no";
  readonly entryId: string;
};

const BUTTON = /^waitlist:(yes|no):([^:]+)$/;

/**
 * Reads the button code Twilio sends as ButtonPayload,
 * "waitlist:yes:<place>" or "waitlist:no:<place>". Undefined for anything
 * else, which then gets the usual automatic reply (AC-15). Pure.
 */
export function parseWaitlistButton(
  payload: string | undefined,
): WaitlistButton | undefined {
  const match = BUTTON.exec(payload ?? "");
  const entryId = z.uuid().safeParse(match?.[2]);
  if (match === null || !entryId.success) {
    return undefined;
  }
  return { answer: match[1] === "yes" ? "yes" : "no", entryId: entryId.data };
}

/** The fixed namespace of the request ids made from Twilio's message ids. */
const SID_NAMESPACE = "6f1b0f0e-6a53-5c0e-9d0c-0f7a1a2b3c10";

/**
 * A request id that is always the same for the same Twilio message id (UUID
 * version 5), so a message delivered twice reads the stored answer (spec
 * 0010, Value sourcing). Pure.
 */
export function requestIdFromSid(messageSid: string): string {
  const hash = createHash("sha1")
    .update(Buffer.from(SID_NAMESPACE.replaceAll("-", ""), "hex"))
    .update(messageSid, "utf8")
    .digest()
    .subarray(0, 16);
  const hex = [...hash]
    .map((byte, index) =>
      index === 6
        ? (byte & 0x0f) | 0x50
        : index === 8
          ? (byte & 0x3f) | 0x80
          : byte,
    )
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

const answered = {
  locale: z.string().min(2),
  game_id: z.uuid().nullish(),
};

/** What api.system_answer_waitlist returns (spec 0010, Answering in WhatsApp). */
export const waitlistAnswerSchema = z.discriminatedUnion("result", [
  z.object({
    ...answered,
    result: z.literal("booked"),
    booking_id: z.uuid(),
    notice_id: z.uuid(),
    values: bookingReceivedValuesSchema,
    club_time_zone: z.string().min(1),
    currency: z.string().regex(/^[A-Z]{3}$/),
  }),
  z.object({
    ...answered,
    result: z.enum([
      "passed",
      "already_booked",
      "not_waiting",
      "spot_gone",
      "payment_overdue",
      "cannot_book",
      "game_cancelled",
      "game_started",
    ]),
  }),
]);

export type WaitlistAnswer = z.infer<typeof waitlistAnswerSchema>;

function translator() {
  // English is the only language in this slice (design.md, Languages).
  return createTranslator({
    locale: "en",
    messages,
    namespace: "notify.waitlistReply",
  });
}

/**
 * The one WhatsApp answer to a tap (spec 0010, AC-14): what happened, and
 * the link that helps next. A booking names the time, field, spot and
 * price, with the pay link and the pay by time when money is owed. Pure.
 */
export function waitlistReplyText(
  answer: WaitlistAnswer,
  siteUrl: string,
): string {
  const t = translator();
  const gameId = answer.game_id ?? undefined;
  const link = siteLink(siteUrl, gameId === undefined ? "/" : `/g/${gameId}`);

  if (answer.result === "payment_overdue") {
    return t("payment_overdue", { link: siteLink(siteUrl, "/me/money") });
  }
  if (answer.result !== "booked") {
    return t(answer.result, { link });
  }

  const { values } = answer;
  const w = wordsFor({
    locale: answer.locale,
    timeZone: answer.club_time_zone,
    currency: answer.currency,
    siteUrl,
    gameId,
    bookingId: answer.booking_id,
  });
  const place = {
    when: w.when(values.starts_at),
    field: values.field_name,
    spot: w.spot(values.slot_no, values.slot_role),
    price: w.money(values.price_sen),
  };
  const booked =
    values.about_name === undefined
      ? t("booked.self", place)
      : t("booked.other", { ...place, name: values.about_name });
  if (!values.payable) {
    return [booked, t("details", { link })].join(" ");
  }
  const payNote =
    values.hold_until === null
      ? w.t("payLater")
      : w.t("payBy", {
          time: dateWords(
            values.hold_until,
            answer.club_time_zone,
            answer.locale,
          ).time,
        });
  return [
    booked,
    payNote,
    t("pay", { link: siteLink(siteUrl, `/pay?booking=${answer.booking_id}`) }),
  ].join(" ");
}

/** The answer when the tap could not be saved: use the app. Pure. */
export function waitlistFailedText(siteUrl: string): string {
  return translator()("failed", { link: siteLink(siteUrl, "/") });
}
