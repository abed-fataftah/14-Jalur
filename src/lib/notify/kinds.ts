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
] as const;

export type NoticeKind = (typeof NOTICE_KINDS)[number];

/** A template name: a kind, or the pay version of booking_received. */
export type TemplateName = NoticeKind | "booking_received_pay";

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

/** booking_moved values (AC-2): the spot before and after the move. */
export const bookingMovedValuesSchema = gameValuesSchema.extend({
  from_slot_no: z.number().int().positive(),
  from_slot_role: z.enum(SPOT_ROLES),
  to_slot_no: z.number().int().positive(),
  to_slot_role: z.enum(SPOT_ROLES),
});

export type BookingMovedValues = z.infer<typeof bookingMovedValuesSchema>;

/** booking_removed and game_cancelled values (AC-2, AC-4): the game only. */
export const gameOnlyValuesSchema = gameValuesSchema;

export type GameOnlyValues = z.infer<typeof gameOnlyValuesSchema>;

/** game_reminder values (AC-5): the game and the spot. */
export const gameReminderValuesSchema = gameValuesSchema.extend({
  slot_no: z.number().int().positive(),
  slot_role: z.enum(SPOT_ROLES),
});

export type GameReminderValues = z.infer<typeof gameReminderValuesSchema>;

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

/**
 * A notice's values read for its kind. Kinds whose values no build step
 * reads yet come back as "other", so a screen shows a plain line.
 */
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
  | { readonly kind: "other"; readonly aboutName: string | undefined };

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
    case "receipt_approved":
    case "receipt_rejected":
    case "hold_expired":
    case "payment_overdue":
    case "block_warning":
    case "unpaid_reminder": {
      const parsed = routedSchema.safeParse(values);
      return parsed.success
        ? { kind: "other", aboutName: parsed.data.about_name }
        : undefined;
    }
  }
}

/** The name of the person a notice is about, when it was sent for someone else (AC-15). Pure. */
export function noticeAboutName(
  values: NoticeValues | undefined,
): string | undefined {
  if (values === undefined) {
    return undefined;
  }
  return values.kind === "other" ? values.aboutName : values.values.about_name;
}

/** True when a string is a known notice kind. Pure. */
export function isNoticeKind(value: string): value is NoticeKind {
  return (NOTICE_KINDS as readonly string[]).includes(value);
}
