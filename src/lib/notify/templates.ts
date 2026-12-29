import { createTranslator } from "next-intl";
import type { z } from "zod";
import messages from "../../../messages/en.json" with { type: "json" };
import { calendarWords, dateWords } from "@/lib/game-time";
import { formatMoney } from "@/lib/money";
import {
  blockWarningValuesSchema,
  bookingMovedValuesSchema,
  bookingReceivedValuesSchema,
  gameChangedValuesSchema,
  gameOnlyValuesSchema,
  gameReminderValuesSchema,
  handoverAnsweredValuesSchema,
  handoverOfferedValuesSchema,
  nextGameOpenValuesSchema,
  paymentOverdueValuesSchema,
  receiptApprovedValuesSchema,
  receiptRejectedValuesSchema,
  unpaidReminderValuesSchema,
  waitlistOfferValuesSchema,
  waitlistRushValuesSchema,
  type BlockWarningValues,
  type BookingMovedValues,
  type BookingReceivedValues,
  type GameChangedValues,
  type GameOnlyValues,
  type GameReminderValues,
  type HandoverAnsweredValues,
  type HandoverOfferedValues,
  type NextGameOpenValues,
  type NoticeKind,
  type PaymentOverdueValues,
  type ReceiptApprovedValues,
  type ReceiptRejectedValues,
  type TemplateName,
  type UnpaidReminderValues,
  type WaitlistOfferValues,
  type WaitlistRushValues,
} from "./kinds";
import { noticePath, siteLink } from "./links";

/** What a template needs besides the notice's own values. */
export type TemplateContext = {
  /** The receiver's language (the template's locale). */
  readonly locale: string;
  readonly timeZone: string;
  readonly currency: string;
  /** NEXT_PUBLIC_SITE_URL. */
  readonly siteUrl: string;
  readonly gameId: string | undefined;
  readonly bookingId: string | undefined;
  /** When the message is made: a "leave free until" line needs that time ahead. */
  readonly now: Date;
};

/** Twilio's numbered template variables: "1", "2", ... */
export type TemplateVariables = Readonly<Record<string, string>>;

/**
 * How many variables each template takes. Kept equal to the template text in
 * docs/setup/whatsapp-templates.md; a unit test checks it per template.
 */
export const TEMPLATE_VARIABLE_COUNTS: Readonly<Record<TemplateName, number>> =
  {
    booking_received: 6,
    booking_received_pay: 7,
    booking_moved: 6,
    booking_removed: 4,
    game_changed: 4,
    game_cancelled: 4,
    game_reminder: 5,
    next_game_open: 5,
    receipt_approved: 5,
    receipt_rejected: 4,
    hold_expired: 4,
    payment_overdue: 5,
    block_warning: 5,
    unpaid_reminder: 5,
    waitlist_offer: 8,
    waitlist_rush: 5,
    waitlist_withdrawn: 4,
    waitlist_removed: 4,
    waitlist_not_filled: 4,
    handover_offered: 7,
    handover_answered: 5,
  };

type SpotRole = BookingReceivedValues["slot_role"];

/** The words every template and WhatsApp answer is made of, in the receiver's language. Pure. */
export function wordsFor(ctx: Omit<TemplateContext, "now">) {
  // English is the only language in this slice (design.md, Languages).
  const t = createTranslator({ locale: "en", messages, namespace: "notify" });
  const tRole = createTranslator({ locale: "en", messages, namespace: "role" });
  const tReason = createTranslator({
    locale: "en",
    messages,
    namespace: "payments.reason",
  });
  const when = (iso: string): string => {
    const words = dateWords(iso, ctx.timeZone, ctx.locale);
    return t("when", {
      weekday: words.weekdayShort,
      day: words.day,
      month: words.monthShort,
      time: words.time,
    });
  };
  return {
    t,
    when,
    who: (aboutName: string | undefined): string => aboutName ?? t("whoSelf"),
    spot: (slot: number, role: SpotRole): string =>
      role === "any"
        ? t("spotAny", { slot })
        : t("spot", { slot, role: tRole(role) }),
    money: (sen: number): string => formatMoney(sen, ctx.currency, ctx.locale),
    day: (iso: string): string => {
      const words = dateWords(iso, ctx.timeZone, ctx.locale);
      return t("day", {
        weekday: words.weekdayShort,
        day: words.day,
        month: words.monthShort,
      });
    },
    calendarDay: (date: string): string => {
      const words = calendarWords(date, ctx.locale);
      return t("day", {
        weekday: words.weekdayShort,
        day: words.day,
        month: words.monthShort,
      });
    },
    reason: (reason: ReceiptRejectedValues["reason"]): string =>
      tReason(reason),
    link: (kind: NoticeKind): string =>
      siteLink(
        ctx.siteUrl,
        noticePath({
          kind,
          gameId: ctx.gameId,
          bookingId: ctx.bookingId,
          payable: false,
        }),
      ),
    gameLink: (): string =>
      siteLink(
        ctx.siteUrl,
        ctx.gameId === undefined ? "/notices" : `/g/${ctx.gameId}`,
      ),
  };
}

function numbered(values: readonly string[]): TemplateVariables {
  return Object.fromEntries(
    values.map((value, index) => [String(index + 1), value]),
  );
}

function bookingReceived(
  template: "booking_received" | "booking_received_pay",
  values: BookingReceivedValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  const head = [
    w.who(values.about_name),
    w.when(values.starts_at),
    values.field_name,
    w.spot(values.slot_no, values.slot_role),
    w.money(values.price_sen),
  ];

  if (template === "booking_received") {
    return numbered([...head, w.gameLink()]);
  }

  const payNote =
    values.hold_until === null
      ? w.t("payLater")
      : w.t("payBy", {
          time: dateWords(values.hold_until, ctx.timeZone, ctx.locale).time,
        });
  const payPath =
    ctx.bookingId === undefined ? "/pay" : `/pay?booking=${ctx.bookingId}`;
  return numbered([...head, payNote, siteLink(ctx.siteUrl, payPath)]);
}

function bookingMoved(
  values: BookingMovedValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  return numbered([
    w.who(values.about_name),
    w.when(values.starts_at),
    values.field_name,
    w.spot(values.from_slot_no, values.from_slot_role),
    w.spot(values.to_slot_no, values.to_slot_role),
    w.gameLink(),
  ]);
}

/**
 * booking_removed, game_cancelled and the plain waitlist notices: who,
 * kickoff, field, link.
 */
function gameOnly(
  values: GameOnlyValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  return numbered([
    w.who(values.about_name),
    w.when(values.starts_at),
    values.field_name,
    w.gameLink(),
  ]);
}

/**
 * The changes of a game edit in words: each changed value after, with what
 * it was. The in app sentence (notice-sentence.ts) says it the same way.
 */
function gameChanges(values: GameChangedValues, ctx: TemplateContext): string {
  const w = wordsFor(ctx);
  const { before, after } = values;
  return [
    before.starts_at !== undefined && after.starts_at !== undefined
      ? w.t("change.kickoff", {
          before: w.when(before.starts_at),
          after: w.when(after.starts_at),
        })
      : undefined,
    before.field_name !== undefined && after.field_name !== undefined
      ? w.t("change.field", {
          before: before.field_name,
          after: after.field_name,
        })
      : undefined,
    before.price_sen !== undefined && after.price_sen !== undefined
      ? w.t("change.price", {
          before: w.money(before.price_sen),
          after: w.money(after.price_sen),
        })
      : undefined,
  ]
    .filter((part) => part !== undefined)
    .join(w.t("change.separator"));
}

function gameChanged(
  values: GameChangedValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  return numbered([
    w.who(values.about_name),
    // Players know the game by the kickoff it had before the change.
    w.when(values.before.starts_at ?? values.starts_at),
    gameChanges(values, ctx),
    w.gameLink(),
  ]);
}

function gameReminder(
  values: GameReminderValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  return numbered([
    w.who(values.about_name),
    w.when(values.starts_at),
    values.field_name,
    w.spot(values.slot_no, values.slot_role),
    w.gameLink(),
  ]);
}

function nextGameOpen(
  values: NextGameOpenValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  return numbered([
    w.who(values.about_name),
    w.when(values.starts_at),
    values.field_name,
    w.money(values.price_sen),
    w.gameLink(),
  ]);
}

/**
 * What a receipt covered, in words: each game's day and amount, money owed
 * with no game as the balance, and any credit left over. The in app
 * sentence (notice-sentence.ts) says it the same way.
 */
function coveredWords(
  values: ReceiptApprovedValues,
  ctx: TemplateContext,
): string {
  const w = wordsFor(ctx);
  const parts = [
    ...values.covered.map((part) =>
      part.starts_at === null
        ? w.t("covered.balance", { amount: w.money(part.amount_sen) })
        : w.t("covered.game", {
            day: w.day(part.starts_at),
            amount: w.money(part.amount_sen),
          }),
    ),
    ...(values.credit_sen > 0
      ? [w.t("covered.credit", { amount: w.money(values.credit_sen) })]
      : []),
  ];
  return parts.length === 0
    ? w.t("covered.nothing")
    : parts.join(w.t("covered.separator"));
}

/** Each overdue game's day and amount, joined. */
function gamesWords(
  games: PaymentOverdueValues["games"],
  ctx: TemplateContext,
): string {
  const w = wordsFor(ctx);
  return games
    .map((game) =>
      w.t("gameAmount", {
        day: w.day(game.starts_at),
        amount: w.money(game.amount_sen),
      }),
    )
    .join(w.t("covered.separator"));
}

function receiptApproved(
  values: ReceiptApprovedValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  return numbered([
    w.who(values.about_name),
    w.money(values.amount_received_sen),
    values.paid_by_name ?? w.t("whoSelf"),
    coveredWords(values, ctx),
    w.link("receipt_approved"),
  ]);
}

function receiptRejected(
  values: ReceiptRejectedValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  return numbered([
    w.who(values.about_name),
    w.money(values.amount_claimed_sen),
    w.reason(values.reason),
    w.link("receipt_rejected"),
  ]);
}

function holdExpired(
  values: GameOnlyValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  return numbered([
    w.who(values.about_name),
    w.when(values.starts_at),
    values.field_name,
    w.gameLink(),
  ]);
}

function paymentOverdue(
  values: PaymentOverdueValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  return numbered([
    w.who(values.about_name),
    w.money(values.total_sen),
    gamesWords(values.games, ctx),
    values.blocked ? w.t("blockedNow") : w.t("payToKeepBooking"),
    w.link("payment_overdue"),
  ]);
}

function blockWarning(
  values: BlockWarningValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  return numbered([
    w.who(values.about_name),
    w.money(values.total_sen),
    gamesWords(values.games, ctx),
    w.calendarDay(values.block_on),
    w.link("block_warning"),
  ]);
}

function unpaidReminder(
  values: UnpaidReminderValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  return numbered([
    w.who(values.about_name),
    w.money(values.amount_sen),
    w.when(values.starts_at),
    values.field_name,
    w.link("unpaid_reminder"),
  ]);
}

/**
 * waitlist_offer (spec 0010): the last variable is the waiting place, which
 * Twilio also puts in the two button ids. The leaving rule is one variable,
 * so feature 11 can change that sentence without a new approval.
 */
function waitlistOffer(
  values: WaitlistOfferValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  return numbered([
    w.who(values.about_name),
    w.when(values.starts_at),
    values.field_name,
    w.spot(values.slot_no, values.slot_role),
    w.money(values.price_sen),
    w.when(values.expires_at),
    w.t("leaveRule"),
    values.entry_id,
  ]);
}

/** waitlist_rush (spec 0010, AC-10): the last variable is the waiting place. */
function waitlistRush(
  values: WaitlistRushValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  return numbered([
    w.who(values.about_name),
    w.when(values.starts_at),
    values.field_name,
    w.money(values.price_sen),
    values.entry_id,
  ]);
}

/**
 * handover_offered (spec 0011): the leaving line is one variable, "Leave
 * free until {time}." while that time is still ahead when the message is
 * made, else "It is too late to leave free.". A free spot has nothing to
 * leave free from, so it says leaving costs nothing.
 */
function handoverOffered(
  values: HandoverOfferedValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  const leave =
    values.price_sen === 0
      ? w.t("handOver.leaveAny")
      : new Date(values.free_until).getTime() > ctx.now.getTime()
        ? w.t("handOver.leaveUntil", { time: w.when(values.free_until) })
        : w.t("handOver.tooLate");
  return numbered([
    w.who(values.about_name),
    values.from_name,
    w.when(values.starts_at),
    values.field_name,
    w.money(values.price_sen),
    leave,
    w.gameLink(),
  ]);
}

/** handover_answered (spec 0011): the friend's answer, as one word set. */
function handoverAnswered(
  values: HandoverAnsweredValues,
  ctx: TemplateContext,
): TemplateVariables {
  const w = wordsFor(ctx);
  return numbered([
    w.who(values.about_name),
    values.to_name,
    values.accepted ? w.t("handOver.accepted") : w.t("handOver.declined"),
    w.when(values.starts_at),
    w.gameLink(),
  ]);
}

/** The result of building a template's variables. */
export type TemplateBuild =
  | { readonly ok: true; readonly variables: TemplateVariables }
  | { readonly ok: false; readonly error: "values_unreadable" };

function build<T>(
  schema: z.ZodType<T>,
  values: unknown,
  make: (parsed: T) => TemplateVariables,
): TemplateBuild {
  const parsed = schema.safeParse(values);
  return parsed.success
    ? { ok: true, variables: make(parsed.data) }
    : { ok: false, error: "values_unreadable" };
}

/**
 * The numbered Twilio variables for a template (spec 0009, How notices are
 * sent, step 2). Text comes from messages/en.json in the receiver's language,
 * money only from formatMoney(), times in the club's time zone, links from
 * the site address. Pure.
 */
export function templateVariables(
  template: TemplateName,
  values: unknown,
  ctx: TemplateContext,
): TemplateBuild {
  switch (template) {
    case "booking_received":
    case "booking_received_pay":
      return build(bookingReceivedValuesSchema, values, (v) =>
        bookingReceived(template, v, ctx),
      );
    case "booking_moved":
      return build(bookingMovedValuesSchema, values, (v) =>
        bookingMoved(v, ctx),
      );
    case "booking_removed":
    case "game_cancelled":
    case "waitlist_withdrawn":
    case "waitlist_removed":
    case "waitlist_not_filled":
      return build(gameOnlyValuesSchema, values, (v) => gameOnly(v, ctx));
    case "game_changed":
      return build(gameChangedValuesSchema, values, (v) => gameChanged(v, ctx));
    case "game_reminder":
      return build(gameReminderValuesSchema, values, (v) =>
        gameReminder(v, ctx),
      );
    case "next_game_open":
      return build(nextGameOpenValuesSchema, values, (v) =>
        nextGameOpen(v, ctx),
      );
    case "receipt_approved":
      return build(receiptApprovedValuesSchema, values, (v) =>
        receiptApproved(v, ctx),
      );
    case "receipt_rejected":
      return build(receiptRejectedValuesSchema, values, (v) =>
        receiptRejected(v, ctx),
      );
    case "hold_expired":
      return build(gameOnlyValuesSchema, values, (v) => holdExpired(v, ctx));
    case "payment_overdue":
      return build(paymentOverdueValuesSchema, values, (v) =>
        paymentOverdue(v, ctx),
      );
    case "block_warning":
      return build(blockWarningValuesSchema, values, (v) =>
        blockWarning(v, ctx),
      );
    case "unpaid_reminder":
      return build(unpaidReminderValuesSchema, values, (v) =>
        unpaidReminder(v, ctx),
      );
    case "waitlist_offer":
      return build(waitlistOfferValuesSchema, values, (v) =>
        waitlistOffer(v, ctx),
      );
    case "waitlist_rush":
      return build(waitlistRushValuesSchema, values, (v) =>
        waitlistRush(v, ctx),
      );
    case "handover_offered":
      return build(handoverOfferedValuesSchema, values, (v) =>
        handoverOffered(v, ctx),
      );
    case "handover_answered":
      return build(handoverAnsweredValuesSchema, values, (v) =>
        handoverAnswered(v, ctx),
      );
  }
}
