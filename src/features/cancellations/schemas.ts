import { z } from "zod";

/**
 * The club's late rule (spec 0011, AC-5): the full charge stays until
 * someone refills the drop, the full charge stays, or a part of it stays.
 */
export const LATE_RULES = ["free_if_refilled", "full", "part"] as const;

export type LateRule = (typeof LATE_RULES)[number];

/** The free leaving hours a game or the club may set (AC-1): 0 means until kickoff. */
export const CANCEL_HOURS = { min: 0, max: 168 } as const;

/** The part a late drop owes under the "part" rule (AC-5). */
export const LATE_PERCENT = { min: 1, max: 99 } as const;

/** The club's cancel rules, as the owner sets them (AC-32). */
export const cancelSettingsSchema = z.object({
  cancelHours: z.number().int().min(CANCEL_HOURS.min).max(CANCEL_HOURS.max),
  lateRule: z.enum(LATE_RULES),
  latePartPercent: z.number().int().min(LATE_PERCENT.min).max(LATE_PERCENT.max),
  handOverOn: z.boolean(),
});

export type CancelSettings = z.infer<typeof cancelSettingsSchema>;

/** Save the club's cancel rules (AC-32). */
export const saveCancelSettingsSchema = z.object({
  requestId: z.uuid(),
  settings: cancelSettingsSchema,
});

export type SaveCancelSettingsInput = z.infer<typeof saveCancelSettingsSchema>;

/** The longest let off reason (AC-12). */
export const MAX_LET_OFF_REASON = 200;

/** Mark a booking as a no show (AC-10, AC-11). Off lets them off too. */
export const markNoShowSchema = z.object({
  requestId: z.uuid(),
  gameId: z.uuid(),
  bookingId: z.uuid(),
  stillOwes: z.boolean(),
});

export type MarkNoShowInput = z.infer<typeof markNoShowSchema>;

/** Take a no show mark off (AC-10, AC-11). */
export const clearNoShowSchema = z.object({
  requestId: z.uuid(),
  gameId: z.uuid(),
  bookingId: z.uuid(),
});

export type ClearNoShowInput = z.infer<typeof clearNoShowSchema>;

/** Let a late dropper or a no show off what they owe (AC-12). */
export const letOffSchema = z.object({
  requestId: z.uuid(),
  gameId: z.uuid(),
  bookingId: z.uuid(),
  reason: z.string().trim().min(1).max(MAX_LET_OFF_REASON),
});

export type LetOffInput = z.input<typeof letOffSchema>;

/** Stop a game that started, or save its price again (AC-16, AC-17). */
export const stopGameSchema = z.object({
  requestId: z.uuid(),
  gameId: z.uuid(),
  version: z.number().int().min(0),
  priceSen: z.number().int().min(0).max(999_999),
});

export type StopGameInput = z.infer<typeof stopGameSchema>;

/** One page of a player's record (AC-13, AC-14). */
export const recordPageSchema = z.number().int().min(0).max(1000);

/** How long after kickoff marks and stops are allowed (AC-10, AC-16). */
export const MARK_WINDOW_MS = 7 * 24 * 3_600_000;

/**
 * Kickoff has passed and the 7 days have not (AC-10, AC-16), by the
 * clock passed in. Postgres checks again on its own clock. Pure.
 */
export function inMarkWindow(startsAt: string, now: Date): boolean {
  const start = new Date(startsAt).getTime();
  return now.getTime() >= start && now.getTime() < start + MARK_WINDOW_MS;
}

/**
 * The stop price the box starts with (AC-16): the game price times the
 * share of time played, to the nearest 10 sen. Undefined once the game's
 * end has passed, so the box starts empty. Pure.
 */
export function suggestedStopPriceSen(
  priceSen: number,
  startsAt: string,
  durationMinutes: number,
  now: Date,
): number | undefined {
  const played = (now.getTime() - new Date(startsAt).getTime()) / 60_000;
  if (played >= durationMinutes || durationMinutes <= 0) {
    return undefined;
  }
  const share = Math.max(0, played) / durationMinutes;
  return Math.min(priceSen, Math.round((priceSen * share) / 10) * 10);
}

/** The most offers one player may make in one game (AC-25). */
export const MAX_HANDOVERS = 5;

/** Offer your spot to one active member (AC-25). */
export const offerSpotSchema = z.object({
  requestId: z.uuid(),
  gameId: z.uuid(),
  toPersonId: z.uuid(),
});

export type OfferSpotInput = z.infer<typeof offerSpotSchema>;

/** Take back an offer that still waits (AC-25). */
export const withdrawHandoverSchema = z.object({
  requestId: z.uuid(),
  gameId: z.uuid(),
  handoverId: z.uuid(),
});

export type WithdrawHandoverInput = z.infer<typeof withdrawHandoverSchema>;

/** The friend's answer to an offer (AC-26). */
export const answerHandoverSchema = z.object({
  requestId: z.uuid(),
  gameId: z.uuid(),
  handoverId: z.uuid(),
  accept: z.boolean(),
});

export type AnswerHandoverInput = z.infer<typeof answerHandoverSchema>;
