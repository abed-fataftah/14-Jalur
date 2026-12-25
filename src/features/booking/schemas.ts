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

/** Leave a game before kickoff (AC-6). */
export const leaveGameSchema = z.object({
  requestId: z.uuid(),
  gameId: z.uuid(),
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
