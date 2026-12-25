"use server";

import { revalidatePath } from "next/cache";
import { getCaller } from "@/lib/auth/caller";
import { fail, failFromDatabase, ok, type ActionResult } from "@/lib/errors";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { trackEvent } from "@/lib/track";
import {
  bookSpotSchema,
  leaveGameSchema,
  moveSpotSchema,
  type BookSpotInput,
  type LeaveGameInput,
  type MoveSpotInput,
} from "./schemas";

/** A booking write's result: the booking and the slot it now holds. */
export type BookingSaved = {
  readonly bookingId: string;
  readonly slotNo: number;
};

function text(data: unknown, key: string): string {
  return typeof data === "object" && data !== null && key in data
    ? String((data as Record<string, unknown>)[key])
    : "";
}

function whole(data: unknown, key: string): number {
  const value = Number(text(data, key));
  return Number.isSafeInteger(value) ? value : 0;
}

/** A visitor never reaches a wrapper: they get not_signed_in here (AC-16). */
async function signedIn(): Promise<boolean> {
  return (await getCaller()).kind === "person";
}

function refreshGamePages(gameId: string): void {
  revalidatePath("/");
  revalidatePath(`/g/${gameId}`);
  revalidatePath(`/admin/games/${gameId}`);
}

/**
 * Books the caller onto a spot of an open game before kickoff (spec 0006,
 * AC-2). With no slot, Postgres picks one (AC-3). The request id is made at
 * the gesture and sent again by Retry, so a retry books once (AC-8).
 */
export async function bookSpot(
  input: BookSpotInput,
): Promise<ActionResult<BookingSaved>> {
  const parsed = bookSpotSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("book_spot", {
    request_id: parsed.data.requestId,
    game_id: parsed.data.gameId,
    slot_no: parsed.data.slotNo,
  });
  if (error) {
    return failFromDatabase(error, "bookSpot");
  }

  trackEvent("booking_saved");
  refreshGamePages(parsed.data.gameId);
  return ok({
    bookingId: text(data, "booking_id"),
    slotNo: whole(data, "slot_no"),
  });
}

/**
 * Moves the caller's own booking to another open spot before kickoff
 * (AC-5). The booking keeps its id and its charge.
 */
export async function moveSpot(
  input: MoveSpotInput,
): Promise<ActionResult<BookingSaved>> {
  const parsed = moveSpotSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("move_my_booking", {
    request_id: parsed.data.requestId,
    game_id: parsed.data.gameId,
    slot_no: parsed.data.slotNo,
  });
  if (error) {
    return failFromDatabase(error, "moveSpot");
  }

  trackEvent("booking_moved");
  refreshGamePages(parsed.data.gameId);
  return ok({
    bookingId: text(data, "booking_id"),
    slotNo: whole(data, "slot_no"),
  });
}

/**
 * The caller leaves a game before kickoff (AC-6). The booking charge is
 * reversed in the same save, and the spot opens.
 */
export async function leaveGame(
  input: LeaveGameInput,
): Promise<ActionResult<undefined>> {
  const parsed = leaveGameSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("leave_game", {
    request_id: parsed.data.requestId,
    game_id: parsed.data.gameId,
  });
  if (error) {
    return failFromDatabase(error, "leaveGame");
  }

  trackEvent("booking_left");
  refreshGamePages(parsed.data.gameId);
  return ok(undefined);
}
