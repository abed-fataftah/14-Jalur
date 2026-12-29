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
