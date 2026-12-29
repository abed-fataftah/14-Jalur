/** The events the app records today. Feature 25 adds more and a real destination. */
export type TrackEventName =
  | "not_found_seen"
  | "error_seen"
  | "no_access_seen"
  | "otp_requested"
  | "otp_verified"
  | "card_created"
  | "game_created"
  | "game_updated"
  | "game_cancelled"
  | "field_added"
  | "game_opened"
  // Pitch booking (spec 0006, AC-19).
  | "booking_started"
  | "booking_saved"
  | "booking_moved"
  | "booking_left"
  | "walkup_added"
  | "booking_admin_moved"
  | "booking_removed"
  // Activity record and undo (spec 0007, AC-16).
  | "activity_undone"
  | "activity_undo_refused"
  // Payment proof and approval (spec 0008).
  | "proof_sent"
  | "proof_send_failed"
  | "proof_withdrawn"
  | "proof_approved"
  | "proof_rejected"
  // Receipt reading and statement matching (spec 0008, child 4).
  | "proofs_approved_all"
  | "statement_imported"
  | "payment_settings_saved"
  | "cash_recorded"
  | "cash_handed_over"
  // Pay timing and limits (spec 0008, child 3).
  | "block_exempt_changed"
  // Notifications (spec 0009).
  | "notice_retried"
  | "notice_retry_refused"
  | "notice_switches_saved"
  | "unpaid_reminded"
  | "unpaid_remind_refused"
  | "notice_settings_saved"
  // Waitlist and auto fill (spec 0010).
  | "waitlist_joined"
  | "waitlist_left"
  | "waitlist_offer_taken"
  | "waitlist_answered"
  // Cancel rules, no shows and credits (spec 0011).
  | "late_drop"
  | "cancel_settings_saved"
  | "refund_recorded"
  | "no_show_marked"
  | "no_show_cleared"
  | "charge_let_off"
  | "game_stopped"
  | "handover_offered"
  | "handover_withdrawn"
  | "handover_answered";

/** What an event may carry besides its name: codes, never personal data. */
export type TrackEventDetail = Readonly<Record<string, string>>;

/**
 * Records that something happened, as one structured log line. Works on the
 * server and in the browser. Never pass personal data in an event name or
 * its detail (an error name, for example, is fine).
 */
export function trackEvent(
  name: TrackEventName,
  detail?: TrackEventDetail,
): void {
  console.info(
    JSON.stringify({
      level: "info",
      event: name,
      ...detail,
      time: new Date().toISOString(),
    }),
  );
}
