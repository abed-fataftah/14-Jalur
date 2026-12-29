import { z } from "zod";

/** Join, leave, or say "No thanks" to a spot (spec 0010, AC-1, AC-2, AC-8). */
export const waitlistGameSchema = z.object({
  requestId: z.uuid(),
  gameId: z.uuid(),
});

/** A phone as the owner types it: a country and the number after its code. */
const typedPhone = z.object({
  country: z.string().regex(/^[A-Z]{2}$/),
  nationalNumber: z.string().trim().min(1).max(30),
});

/**
 * Put someone on the waitlist (AC-19): exactly one of a person or a walk up
 * name (1 to 40 letters after trimming), and an optional phone.
 */
export const addWaitingSchema = z
  .object({
    requestId: z.uuid(),
    gameId: z.uuid(),
    personId: z.uuid().optional(),
    walkUpName: z.string().trim().min(1).max(40).optional(),
    phone: typedPhone.optional(),
  })
  .refine(
    (input) =>
      (input.personId === undefined) !== (input.walkUpName === undefined),
  )
  .refine(
    (input) => input.phone === undefined || input.walkUpName !== undefined,
  );

/** Put a waiting person in front of another, or last with none given (AC-18). */
export const moveWaitingSchema = z.object({
  requestId: z.uuid(),
  gameId: z.uuid(),
  entryId: z.uuid(),
  beforeEntryId: z.uuid().optional(),
});

/** Take someone off the waitlist (AC-20). */
export const removeWaitingSchema = z.object({
  requestId: z.uuid(),
  gameId: z.uuid(),
  entryId: z.uuid(),
});

/** The limits of the two club settings (AC-25), as the clubs checks hold them. */
export const OFFER_MINUTES = { min: 15, max: 1440 } as const;
export const RUSH_HOURS = { min: 0, max: 48 } as const;

/** How long an offer lasts, and how long before kickoff everyone is told at once. */
export const waitlistSettingsSchema = z.object({
  offerMinutes: z.number().int().min(OFFER_MINUTES.min).max(OFFER_MINUTES.max),
  rushHours: z.number().int().min(RUSH_HOURS.min).max(RUSH_HOURS.max),
});

export type WaitlistSettings = z.infer<typeof waitlistSettingsSchema>;

/** Save the club's waitlist settings (AC-25). */
export const saveWaitlistSettingsSchema = z.object({
  requestId: z.uuid(),
  settings: waitlistSettingsSchema,
});

export type WaitlistGameInput = z.infer<typeof waitlistGameSchema>;
export type AddWaitingInput = z.infer<typeof addWaitingSchema>;
export type MoveWaitingInput = z.infer<typeof moveWaitingSchema>;
export type RemoveWaitingInput = z.infer<typeof removeWaitingSchema>;
export type SaveWaitlistSettingsInput = z.infer<
  typeof saveWaitlistSettingsSchema
>;
