import { z } from "zod";

/** The highest slot a game can have: 11 a side, three sides' worth of spots. */
export const MAX_SLOT = 33;

const slotNo = z.number().int().min(1).max(MAX_SLOT);

/** Book a spot (spec 0006, AC-2). No slot: Postgres picks one (AC-3). */
export const bookSpotSchema = z.object({
  requestId: z.uuid(),
  gameId: z.uuid(),
  slotNo: slotNo.optional(),
});

/** Move your own booking to another open spot (AC-5). */
export const moveSpotSchema = z.object({
  requestId: z.uuid(),
  gameId: z.uuid(),
  slotNo,
});

/**
 * Leave a game before kickoff (AC-6). After free time the "I can't come"
 * dialog sends acceptLate, which makes it a late drop (spec 0011, AC-4).
 */
export const leaveGameSchema = z.object({
  requestId: z.uuid(),
  gameId: z.uuid(),
  acceptLate: z.boolean().optional(),
});

/** A phone as the owner types it: a country and the number after its code. */
const typedPhone = z.object({
  country: z.string().regex(/^[A-Z]{2}$/),
  nationalNumber: z.string().trim().min(1).max(30),
});

/**
 * Add a player or a walk up to a spot (AC-13): exactly one of a person or a
 * walk up name (1 to 40 letters after trimming), and an optional phone.
 */
export const addPlayerSchema = z
  .object({
    requestId: z.uuid(),
    gameId: z.uuid(),
    slotNo,
    personId: z.uuid().optional(),
    walkUpName: z.string().trim().min(1).max(40).optional(),
    phone: typedPhone.optional(),
    /** The waitlist offer the admin saw on the spot and chose to use anyway (spec 0010, AC-21). */
    expectedOfferId: z.uuid().optional(),
  })
  .refine(
    (input) =>
      (input.personId === undefined) !== (input.walkUpName === undefined),
  )
  .refine(
    (input) => input.phone === undefined || input.walkUpName !== undefined,
  );

/** "This number is {name}": who holds a typed phone (AC-13). */
export const lookUpPhoneSchema = typedPhone;

/** Move any booking, or swap with the booking the admin saw there (AC-14). */
export const moveBookingSchema = z.object({
  requestId: z.uuid(),
  gameId: z.uuid(),
  bookingId: z.uuid(),
  slotNo,
  expectedHolderBookingId: z.uuid().optional(),
  expectedOfferId: z.uuid().optional(),
});

/** Remove any booking (AC-15). */
export const removeBookingSchema = z.object({
  requestId: z.uuid(),
  gameId: z.uuid(),
  bookingId: z.uuid(),
  /** "They dropped late": the removal is a late drop (spec 0011, AC-8). */
  droppedLate: z.boolean().optional(),
});

/**
 * The spot kept in the address after sign in (AC-10): a whole number from 1
 * to the game's limit, else undefined. Pure.
 */
export function spotFromAddress(
  value: string | readonly string[] | undefined,
  playerLimit: number,
): number | undefined {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    return undefined;
  }
  const slot = Number(value);
  return slot <= playerLimit ? slot : undefined;
}

export type BookSpotInput = z.infer<typeof bookSpotSchema>;
export type MoveSpotInput = z.infer<typeof moveSpotSchema>;
export type LeaveGameInput = z.infer<typeof leaveGameSchema>;
export type AddPlayerInput = z.infer<typeof addPlayerSchema>;
export type LookUpPhoneInput = z.infer<typeof lookUpPhoneSchema>;
export type MoveBookingInput = z.infer<typeof moveBookingSchema>;
export type RemoveBookingInput = z.infer<typeof removeBookingSchema>;
