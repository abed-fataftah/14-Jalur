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
  | "game_opened";

/**
 * Records that something happened, as one structured log line. Works on the
 * server and in the browser. Never pass personal data in an event name.
 */
export function trackEvent(name: TrackEventName): void {
  console.info(
    JSON.stringify({
      level: "info",
      event: name,
      time: new Date().toISOString(),
    }),
  );
}
