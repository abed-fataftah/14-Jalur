/** Seconds between two code requests for one number (auth.sms.max_frequency). */
export const RESEND_SECONDS = 60;

/** A wait in seconds as "m:ss", for the countdown and the too many tries message. Pure. */
export function formatWait(seconds: number): string {
  const whole = Math.max(0, Math.ceil(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

/** Seconds left until a moment, never below 0. Pure. */
export function secondsLeft(untilMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil((untilMs - nowMs) / 1000));
}
