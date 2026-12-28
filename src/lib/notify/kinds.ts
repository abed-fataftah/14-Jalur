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

/**
 * A notice's values read for its kind. Kinds whose values this build step
 * does not read yet come back as "other", so a screen shows a plain line.
 */
export type NoticeValues =
  | {
      readonly kind: "booking_received";
      readonly values: BookingReceivedValues;
    }
  | { readonly kind: "other"; readonly aboutName: string | undefined };

/** Parses a notice's stored values for its kind. Undefined when they do not parse. Pure. */
export function parseNoticeValues(
  kind: NoticeKind,
  values: unknown,
): NoticeValues | undefined {
  switch (kind) {
    case "booking_received": {
      const parsed = bookingReceivedValuesSchema.safeParse(values);
      return parsed.success
        ? { kind: "booking_received", values: parsed.data }
        : undefined;
    }
    case "booking_moved":
    case "booking_removed":
    case "game_changed":
    case "game_cancelled":
    case "game_reminder":
    case "next_game_open":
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

/** True when a string is a known notice kind. Pure. */
export function isNoticeKind(value: string): value is NoticeKind {
  return (NOTICE_KINDS as readonly string[]).includes(value);
}
