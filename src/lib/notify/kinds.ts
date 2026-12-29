import { z } from "zod";

/** Every notice kind (spec 0009, Notice kinds). Matches notices_kind_check. */
export const NOTICE_KINDS = [
  "booking_received",
  "booking_moved",
  "booking_removed",
  "game_changed",
  "game_cancelled",
  "game_reminder",
  "next_game_open",
  "receipt_approved",
  "receipt_rejected",
  "hold_expired",
  "payment_overdue",
  "block_warning",
  "unpaid_reminder",
  // Waitlist and auto fill (spec 0010).
  "waitlist_offer",
  "waitlist_rush",
  "waitlist_withdrawn",
  "waitlist_removed",
  "waitlist_not_filled",
  // Cancel rules, no shows and credits (spec 0011).
  "handover_offered",
  "handover_answered",
  "late_drop_refilled",
  "no_show_marked",
  "game_stopped",
  "refund_sent",
  "moved_to_waitlist",
  // The owner's notice of a late drop: in the app only, never sent (AC-30).
  "late_drop",
] as const;

export type NoticeKind = (typeof NOTICE_KINDS)[number];

/**
 * Every WhatsApp template: each kind sent by WhatsApp, the pay version of
 * booking_received, and the versions of spec 0011 that add the free leaving
 * time or the money involved. Matches notice_templates_kind_check.
 */
export const TEMPLATE_NAMES = [
  ...NOTICE_KINDS.filter(
    (kind): kind is Exclude<NoticeKind, "late_drop"> => kind !== "late_drop",
  ),
  "booking_received_pay",
  "booking_received_until",
  "booking_received_pay_until",
  "game_reminder_free",
  "game_changed_until",
  "game_cancelled_credit",
  "booking_removed_owes",
] as const;

/** A template name (TEMPLATE_NAMES). */
export type TemplateName =
  | Exclude<NoticeKind, "late_drop">
  | "booking_received_pay"
  | "booking_received_until"
  | "booking_received_pay_until"
  | "game_reminder_free"
  | "game_changed_until"
  | "game_cancelled_credit"
  | "booking_removed_owes";

/** Where a notice's WhatsApp copy stands. Matches notices_whatsapp_status_check. */
export const NOTICE_STATUSES = [
  "waiting",
  "sent",
  "delivered",
  "read",
  "failed",
  "opted_out",
  "no_recipient",
  "not_needed",
  "replaced",
] as const;

export type NoticeStatus = (typeof NOTICE_STATUSES)[number];

/** Why a send failed (spec 0009, Failure reasons). Matches notices_failure_reason_check. */
export const FAILURE_REASONS = [
  "invalid_number",
  "not_on_whatsapp",
  "blocked_by_user",
  "template_rejected",
  "outside_allowed_countries",
  "template_missing",
  "twilio_unavailable",
  "unknown",
] as const;

export type FailureReason = (typeof FAILURE_REASONS)[number];

const SPOT_ROLES = [
  "keeper",
  "defender",
  "midfielder",
  "forward",
  "any",
] as const;

/** The values stored on every notice made for someone else (AC-15). */
const routedSchema = z.object({
  about_name: z.string().min(1).optional(),
});

/** booking_received values (AC-1), as app.notify_booking_received stores them. */
export const bookingReceivedValuesSchema = routedSchema.extend({
  starts_at: z.string().min(1),
  field_name: z.string().min(1),
  price_sen: z.number().int().nonnegative(),
  slot_no: z.number().int().positive(),
  slot_role: z.enum(SPOT_ROLES),
  booked_by_admin: z.boolean(),
  payable: z.boolean(),
  hold_until: z.string().min(1).nullable(),
});

export type BookingReceivedValues = z.infer<typeof bookingReceivedValuesSchema>;

/** What every game notice says about the game (app.notice_game_values). */
const gameValuesSchema = routedSchema.extend({
  starts_at: z.string().min(1),
  field_name: z.string().min(1),
});

/** The free leaving time a version adds, read at send time (spec 0011). */
const freeUntilSchema = z.object({ free_until: z.string().min(1) });

/** booking_received_until and booking_received_pay_until values. */
export const bookingReceivedUntilValuesSchema =
  bookingReceivedValuesSchema.extend(freeUntilSchema.shape);

export type BookingReceivedUntilValues = z.infer<
  typeof bookingReceivedUntilValuesSchema
>;

/** booking_moved values (AC-2): the spot before and after the move. */
export const bookingMovedValuesSchema = gameValuesSchema.extend({
  from_slot_no: z.number().int().positive(),
  from_slot_role: z.enum(SPOT_ROLES),
  to_slot_no: z.number().int().positive(),
  to_slot_role: z.enum(SPOT_ROLES),
});

export type BookingMovedValues = z.infer<typeof bookingMovedValuesSchema>;

/**
 * booking_removed and game_cancelled values (AC-2, AC-4): the game, and
 * (spec 0011) what a late removal owes or what a cancel gave back.
 */
export const gameOnlyValuesSchema = gameValuesSchema.extend({
  owes_sen: z.number().int().nonnegative().optional(),
  credit_sen: z.number().int().nonnegative().optional(),
});

export type GameOnlyValues = z.infer<typeof gameOnlyValuesSchema>;

/** game_reminder values (AC-5): the game and the spot. */
export const gameReminderValuesSchema = gameValuesSchema.extend({
  slot_no: z.number().int().positive(),
  slot_role: z.enum(SPOT_ROLES),
});

export type GameReminderValues = z.infer<typeof gameReminderValuesSchema>;

/** game_reminder_free values (spec 0011, AC-29): the reminder and the free time. */
export const gameReminderFreeValuesSchema = gameReminderValuesSchema.extend(
  freeUntilSchema.shape,
);

export type GameReminderFreeValues = z.infer<
  typeof gameReminderFreeValuesSchema
>;

/** next_game_open values (AC-6): the game and its price. */
export const nextGameOpenValuesSchema = gameValuesSchema.extend({
  price_sen: z.number().int().nonnegative(),
});

export type NextGameOpenValues = z.infer<typeof nextGameOpenValuesSchema>;

/** One side of a game change: only the values that changed. */
const gameChangeSideSchema = z.object({
  starts_at: z.string().min(1).optional(),
  field_name: z.string().min(1).optional(),
  price_sen: z.number().int().nonnegative().optional(),
});

/**
 * game_changed values (AC-3): the changed values before the first edit and
 * after the last, and the kickoff as it is now.
 */
export const gameChangedValuesSchema = routedSchema.extend({
  starts_at: z.string().min(1),
  before: gameChangeSideSchema,
  after: gameChangeSideSchema,
});

export type GameChangedValues = z.infer<typeof gameChangedValuesSchema>;

/** game_changed_until values (spec 0011, AC-19): the change and the new free time. */
export const gameChangedUntilValuesSchema = gameChangedValuesSchema.extend(
  freeUntilSchema.shape,
);

export type GameChangedUntilValues = z.infer<
  typeof gameChangedUntilValuesSchema
>;

/** game_cancelled_credit values (spec 0011, AC-15): what came back. */
export const gameCancelledCreditValuesSchema = gameValuesSchema.extend({
  credit_sen: z.number().int().positive(),
});

export type GameCancelledCreditValues = z.infer<
  typeof gameCancelledCreditValuesSchema
>;

/** booking_removed_owes values (spec 0011, AC-8): what a late removal owes. */
export const bookingRemovedOwesValuesSchema = gameValuesSchema.extend({
  owes_sen: z.number().int().positive(),
});

export type BookingRemovedOwesValues = z.infer<
  typeof bookingRemovedOwesValuesSchema
>;

/** One game a payment notice names: its kickoff and the amount. */
const gameAmountSchema = z.object({
  starts_at: z.string().min(1),
  amount_sen: z.number().int().nonnegative(),
});

/** One part of what a receipt covered: a game, or the balance (no game). */
const coveredSchema = z.object({
  starts_at: z.string().min(1).nullable(),
  amount_sen: z.number().int().nonnegative(),
});

/**
 * receipt_approved values (AC-7): the amount received and what it covered.
 * paid_by_name is set on the notice of a covered person who did not send it.
 */
export const receiptApprovedValuesSchema = routedSchema.extend({
  amount_received_sen: z.number().int().nonnegative(),
  credit_sen: z.number().int().nonnegative(),
  covered: z.array(coveredSchema),
  paid_by_name: z.string().min(1).optional(),
});

export type ReceiptApprovedValues = z.infer<typeof receiptApprovedValuesSchema>;

/** The reasons a receipt is rejected (spec 0008). Matches reject_proof. */
const REJECT_REASONS = [
  "amount_mismatch",
  "unreadable",
  "wrong_account",
  "already_used",
  "no_money_arrived",
] as const;

/** receipt_rejected values (AC-8): the reason and the amount claimed. */
export const receiptRejectedValuesSchema = routedSchema.extend({
  reason: z.enum(REJECT_REASONS),
  amount_claimed_sen: z.number().int().nonnegative(),
});

export type ReceiptRejectedValues = z.infer<typeof receiptRejectedValuesSchema>;

/** payment_overdue values (AC-10): the total, each game, and whether booking is blocked. */
export const paymentOverdueValuesSchema = routedSchema.extend({
  total_sen: z.number().int().nonnegative(),
  games: z.array(gameAmountSchema).min(1),
  blocked: z.boolean(),
});

export type PaymentOverdueValues = z.infer<typeof paymentOverdueValuesSchema>;

/** block_warning values (AC-11): the total, each game, and the local date the block starts. */
export const blockWarningValuesSchema = routedSchema.extend({
  total_sen: z.number().int().nonnegative(),
  games: z.array(gameAmountSchema).min(1),
  block_on: z.iso.date(),
});

export type BlockWarningValues = z.infer<typeof blockWarningValuesSchema>;

/** unpaid_reminder values (AC-12): the game and what is still owed for it. */
export const unpaidReminderValuesSchema = gameValuesSchema.extend({
  amount_sen: z.number().int().nonnegative(),
});

export type UnpaidReminderValues = z.infer<typeof unpaidReminderValuesSchema>;

/** waitlist_offer values (spec 0010): the held spot, its price and when the offer ends. */
export const waitlistOfferValuesSchema = gameValuesSchema.extend({
  price_sen: z.number().int().nonnegative(),
  slot_no: z.number().int().positive(),
  slot_role: z.enum(SPOT_ROLES),
  expires_at: z.string().min(1),
  entry_id: z.uuid(),
  /** The game's cutoff, added at send time (spec 0011). */
  cutoff: z.string().min(1).optional(),
});

export type WaitlistOfferValues = z.infer<typeof waitlistOfferValuesSchema>;

/** waitlist_rush values (spec 0010, AC-10): the price of the spot they would get. */
export const waitlistRushValuesSchema = gameValuesSchema.extend({
  price_sen: z.number().int().nonnegative(),
  entry_id: z.uuid(),
});

export type WaitlistRushValues = z.infer<typeof waitlistRushValuesSchema>;

/**
 * handover_offered values (spec 0011): who offers, the price, the free
 * leaving time the friend would take over, and the offer.
 */
export const handoverOfferedValuesSchema = gameValuesSchema.extend({
  from_name: z.string().min(1),
  price_sen: z.number().int().nonnegative(),
  free_until: z.string().min(1),
  handover_id: z.uuid(),
});

export type HandoverOfferedValues = z.infer<typeof handoverOfferedValuesSchema>;

/** handover_answered values (spec 0011): the friend's name and their answer. */
export const handoverAnsweredValuesSchema = gameValuesSchema.extend({
  to_name: z.string().min(1),
  accepted: z.boolean(),
});

export type HandoverAnsweredValues = z.infer<
  typeof handoverAnsweredValuesSchema
>;

/** late_drop_refilled values (spec 0011, AC-6): what is no longer owed. */
export const lateDropRefilledValuesSchema = gameValuesSchema.extend({
  amount_sen: z.number().int().nonnegative(),
});

export type LateDropRefilledValues = z.infer<
  typeof lateDropRefilledValuesSchema
>;

/** no_show_marked values (spec 0011, AC-10): what is still owed. */
export const noShowMarkedValuesSchema = gameValuesSchema.extend({
  owes_sen: z.number().int().nonnegative(),
});

export type NoShowMarkedValues = z.infer<typeof noShowMarkedValuesSchema>;

/**
 * game_stopped values (spec 0011, AC-16): the person's new amount, the stop
 * price, and what came back to them as sender.
 */
export const gameStoppedValuesSchema = gameValuesSchema.extend({
  price_sen: z.number().int().nonnegative(),
  stop_price_sen: z.number().int().nonnegative(),
  credit_sen: z.number().int().nonnegative(),
});

export type GameStoppedValues = z.infer<typeof gameStoppedValuesSchema>;

/** refund_sent values (spec 0011, AC-22): the amount and how it was sent. */
export const refundSentValuesSchema = routedSchema.extend({
  amount_sen: z.number().int().positive(),
  method: z.enum(["transfer", "cash"]),
  payment_id: z.uuid(),
});

export type RefundSentValues = z.infer<typeof refundSentValuesSchema>;

/** moved_to_waitlist values (spec 0011, AC-20): the place on the waitlist. */
export const movedToWaitlistValuesSchema = gameValuesSchema.extend({
  rank: z.number().int().positive(),
  entry_id: z.uuid(),
});

export type MovedToWaitlistValues = z.infer<typeof movedToWaitlistValuesSchema>;

/** late_drop values (spec 0011, AC-30): who dropped, the rule, what they owe. */
export const lateDropValuesSchema = gameValuesSchema.extend({
  person_name: z.string().min(1),
  rule: z.enum(["free_if_refilled", "full", "part"]),
  owes_sen: z.number().int().nonnegative(),
});

export type LateDropValues = z.infer<typeof lateDropValuesSchema>;

/** A notice's values read for its kind. */
export type NoticeValues =
  | {
      readonly kind: "booking_received";
      readonly values: BookingReceivedValues;
    }
  | { readonly kind: "booking_moved"; readonly values: BookingMovedValues }
  | { readonly kind: "booking_removed"; readonly values: GameOnlyValues }
  | { readonly kind: "game_changed"; readonly values: GameChangedValues }
  | { readonly kind: "game_cancelled"; readonly values: GameOnlyValues }
  | { readonly kind: "game_reminder"; readonly values: GameReminderValues }
  | { readonly kind: "next_game_open"; readonly values: NextGameOpenValues }
  | {
      readonly kind: "receipt_approved";
      readonly values: ReceiptApprovedValues;
    }
  | {
      readonly kind: "receipt_rejected";
      readonly values: ReceiptRejectedValues;
    }
  | { readonly kind: "hold_expired"; readonly values: GameOnlyValues }
  | { readonly kind: "payment_overdue"; readonly values: PaymentOverdueValues }
  | { readonly kind: "block_warning"; readonly values: BlockWarningValues }
  | { readonly kind: "unpaid_reminder"; readonly values: UnpaidReminderValues }
  | { readonly kind: "waitlist_offer"; readonly values: WaitlistOfferValues }
  | { readonly kind: "waitlist_rush"; readonly values: WaitlistRushValues }
  | { readonly kind: "waitlist_withdrawn"; readonly values: GameOnlyValues }
  | { readonly kind: "waitlist_removed"; readonly values: GameOnlyValues }
  | { readonly kind: "waitlist_not_filled"; readonly values: GameOnlyValues }
  | {
      readonly kind: "handover_offered";
      readonly values: HandoverOfferedValues;
    }
  | {
      readonly kind: "handover_answered";
      readonly values: HandoverAnsweredValues;
    }
  | {
      readonly kind: "late_drop_refilled";
      readonly values: LateDropRefilledValues;
    }
  | { readonly kind: "no_show_marked"; readonly values: NoShowMarkedValues }
  | { readonly kind: "game_stopped"; readonly values: GameStoppedValues }
  | { readonly kind: "refund_sent"; readonly values: RefundSentValues }
  | {
      readonly kind: "moved_to_waitlist";
      readonly values: MovedToWaitlistValues;
    }
  | { readonly kind: "late_drop"; readonly values: LateDropValues };

/** Parses a notice's stored values for its kind. Undefined when they do not parse. Pure. */
export function parseNoticeValues(
  kind: NoticeKind,
  values: unknown,
): NoticeValues | undefined {
  switch (kind) {
    case "booking_received": {
      const parsed = bookingReceivedValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
    case "booking_moved": {
      const parsed = bookingMovedValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
    case "booking_removed":
    case "game_cancelled": {
      const parsed = gameOnlyValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
    case "game_changed": {
      const parsed = gameChangedValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
    case "game_reminder": {
      const parsed = gameReminderValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
    case "next_game_open": {
      const parsed = nextGameOpenValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
    case "receipt_approved": {
      const parsed = receiptApprovedValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
    case "receipt_rejected": {
      const parsed = receiptRejectedValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
    case "hold_expired":
    case "waitlist_withdrawn":
    case "waitlist_removed":
    case "waitlist_not_filled": {
      const parsed = gameOnlyValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
    case "payment_overdue": {
      const parsed = paymentOverdueValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
    case "block_warning": {
      const parsed = blockWarningValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
    case "unpaid_reminder": {
      const parsed = unpaidReminderValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
    case "waitlist_offer": {
      const parsed = waitlistOfferValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
    case "waitlist_rush": {
      const parsed = waitlistRushValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
    case "handover_offered": {
      const parsed = handoverOfferedValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
    case "handover_answered": {
      const parsed = handoverAnsweredValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
    case "late_drop_refilled": {
      const parsed = lateDropRefilledValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
    case "no_show_marked": {
      const parsed = noShowMarkedValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
    case "game_stopped": {
      const parsed = gameStoppedValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
    case "refund_sent": {
      const parsed = refundSentValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
    case "moved_to_waitlist": {
      const parsed = movedToWaitlistValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
    case "late_drop": {
      const parsed = lateDropValuesSchema.safeParse(values);
      return parsed.success ? { kind, values: parsed.data } : undefined;
    }
  }
}

/** The name of the person a notice is about, when it was sent for someone else (AC-15). Pure. */
export function noticeAboutName(
  values: NoticeValues | undefined,
): string | undefined {
  return values?.values.about_name;
}

/** True when a string is a known notice kind. Pure. */
export function isNoticeKind(value: string): value is NoticeKind {
  return (NOTICE_KINDS as readonly string[]).includes(value);
}
