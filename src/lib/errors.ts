import { logger } from "@/lib/logger";

/**
 * The one list of named errors. A database function reports a business error
 * with errcode P0001 and the error name as its message (for example
 * "spot_taken"). Each name maps to a message key in messages/en.json.
 * Each feature adds its own names here.
 */
export const ERROR_MESSAGE_KEYS = {
  not_signed_in: "errors.not_signed_in",
  not_allowed: "errors.not_allowed",
  request_id_missing: "errors.general",
  request_id_reused: "errors.general",
  invalid_input: "errors.invalid_input",
  // Data model (spec 0002). A feature that shows one of these on a screen
  // gives it its own message then.
  person_not_found: "errors.general",
  club_not_found: "errors.general",
  not_a_member: "errors.not_a_member",
  invalid_amount: "errors.general",
  reason_required: "errors.reason_required",
  not_enough_credit: "errors.not_enough_credit",
  charge_not_found: "errors.general",
  charge_already_reversed: "errors.general",
  payment_not_found: "errors.general",
  payment_already_reversed: "errors.general",
  payment_already_refunded: "errors.payment_already_refunded",
  over_allocated: "errors.general",
  money_rows_are_final: "errors.general",
  // Design system (spec 0003): parseFormation's error. Game creation (spec
  // 0005) shows it under the Formation field.
  invalid_formation: "errors.invalid_formation",
  // Phone sign in and roles (spec 0004).
  invalid_phone: "signIn.phone.invalid",
  country_not_allowed: "signIn.phone.countryNotAllowed",
  too_many_tries: "signIn.tooMany",
  captcha_failed: "signIn.captchaFailed",
  send_failed: "signIn.sendFailed",
  code_invalid: "signIn.code.invalid",
  display_name_taken: "card.name.taken",
  account_unavailable: "errors.account_unavailable",
  phone_in_use: "errors.phone_in_use",
  phone_change_failed: "errors.phone_change_failed",
  member_not_found: "errors.general",
  owner_role_fixed: "errors.owner_role_fixed",
  not_a_helper: "errors.general",
  own_payment_not_allowed: "errors.own_payment_not_allowed",
  merge_two_accounts: "errors.merge_two_accounts",
  merge_booking_clash: "errors.merge_booking_clash",
  merge_not_allowed: "errors.merge_not_allowed",
  merge_not_found: "errors.general",
  merge_undo_blocked: "errors.merge_undo_blocked",
  // Game creation and weekly games (spec 0005).
  start_in_past: "errors.start_in_past",
  invalid_spot_count: "errors.invalid_spot_count",
  field_not_found: "errors.field_not_found",
  field_name_taken: "errors.field_name_taken",
  game_not_found: "errors.game_not_found",
  game_changed: "errors.game_changed",
  game_started: "errors.game_started",
  game_not_open: "errors.game_not_open",
  format_locked: "errors.format_locked",
  spots_below_booked: "errors.spots_below_booked",
  series_not_running: "errors.series_not_running",
  // Pitch booking (spec 0006).
  spot_taken: "errors.spot_taken",
  spot_not_found: "errors.spot_not_found",
  keeper_spot_held: "errors.keeper_spot_held",
  already_booked: "errors.already_booked",
  game_full: "errors.game_full",
  not_booked: "errors.not_booked",
  booking_not_found: "errors.booking_not_found",
  member_blocked: "errors.member_blocked",
  payer_not_a_member: "errors.payer_not_a_member",
  game_ended: "errors.game_ended",
  // Activity record and undo (spec 0007).
  activity_not_found: "errors.activity_not_found",
  activity_not_undoable: "errors.activity_not_undoable",
  activity_already_undone: "errors.activity_already_undone",
  undo_changed_since: "errors.undo_changed_since",
  activity_is_final: "errors.activity_is_final",
  // Payment proof and approval (spec 0008).
  upload_not_found: "errors.upload_not_found",
  invalid_targets: "errors.invalid_targets",
  too_many_waiting: "errors.too_many_waiting",
  proof_not_found: "errors.proof_not_found",
  proof_changed: "errors.proof_changed",
  invalid_reason: "errors.invalid_reason",
  proof_rows_are_final: "errors.general",
  // Cash and handovers (spec 0008, child 2).
  received_by_not_allowed: "errors.received_by_not_allowed",
  more_than_held: "errors.more_than_held",
  cash_already_handed_over: "errors.cash_already_handed_over",
  // Pay timing and limits (spec 0008, child 3).
  payment_overdue: "errors.payment_overdue",
  // Notifications (spec 0009).
  notice_not_found: "errors.notice_not_found",
  notice_not_failed: "errors.notice_not_failed",
  already_reminded_today: "errors.already_reminded_today",
  nothing_to_remind: "errors.nothing_to_remind",
  // Waitlist and auto fill (spec 0010).
  spot_offered: "errors.spot_offered",
  spot_free: "errors.spot_free",
  already_waiting: "errors.already_waiting",
  not_waiting: "errors.not_waiting",
  spot_gone: "errors.spot_gone",
  // Cancel rules, no shows and credits (spec 0011).
  cutoff_passed: "errors.cutoff_passed",
  booked_changed: "errors.booked_changed",
  own_mark_not_allowed: "errors.own_mark_not_allowed",
  game_not_started: "errors.game_not_started",
  mark_window_closed: "errors.mark_window_closed",
  nothing_owed: "errors.nothing_owed",
  hand_over_off: "errors.hand_over_off",
  already_offered: "errors.already_offered",
  too_many_handovers: "errors.too_many_handovers",
  handover_ended: "errors.handover_ended",
} as const;

export type ErrorName = keyof typeof ERROR_MESSAGE_KEYS;
export type ErrorMessageKey =
  (typeof ERROR_MESSAGE_KEYS)[ErrorName] | "errors.general";

export const GENERAL_ERROR_KEY = "errors.general" as const;

/**
 * What every Server Action returns. A screen shows success only after ok is
 * true. A failure may carry a detail for the screen, such as a suggested
 * display name or a wait in seconds. A detail never holds personal data
 * beyond what the caller may already see.
 */
export type ActionResult<T = undefined> =
  | { ok: true; data: T }
  | {
      ok: false;
      error: ErrorName | "unknown";
      messageKey: ErrorMessageKey;
      detail?: string;
    };

/** Wraps data in a success result. */
export function ok<T>(data: T): ActionResult<T> {
  return { ok: true, data };
}

/** A failure with its message key, and a detail when one is given. */
export function fail(error: ErrorName, detail?: string): ActionResult<never> {
  return detail === undefined
    ? { ok: false, error, messageKey: ERROR_MESSAGE_KEYS[error] }
    : { ok: false, error, messageKey: ERROR_MESSAGE_KEYS[error], detail };
}

function isErrorName(value: string): value is ErrorName {
  return Object.hasOwn(ERROR_MESSAGE_KEYS, value);
}

type DatabaseErrorLike = {
  code?: string | null;
  message?: string | null;
  details?: string | null;
};

/**
 * Turns an error from a database call into a result the screen can show.
 * An error that is not on the list shows the general message and is logged.
 */
export function failFromDatabase(
  error: DatabaseErrorLike,
  action: string,
): ActionResult<never> {
  const name = error.message ?? "";
  if (error.code === "P0001" && isErrorName(name)) {
    return fail(name, error.details ?? undefined);
  }
  logger.error("action.unlisted_error", {
    action,
    code: error.code ?? null,
    message: name,
  });
  return { ok: false, error: "unknown", messageKey: GENERAL_ERROR_KEY };
}
