"use server";

import { revalidatePath } from "next/cache";
import { getSignInSettings } from "@/features/sign-in/queries";
import { getCaller } from "@/lib/auth/caller";
import { fail, failFromDatabase, ok, type ActionResult } from "@/lib/errors";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { parseMobile } from "@/lib/phone";
import { trackEvent } from "@/lib/track";
import { findMemberByPhone } from "./queries";
import {
  addPlayerSchema,
  bookSpotSchema,
  leaveGameSchema,
  lookUpPhoneSchema,
  moveBookingSchema,
  moveSpotSchema,
  removeBookingSchema,
  type AddPlayerInput,
  type BookSpotInput,
  type LeaveGameInput,
  type LookUpPhoneInput,
  type MoveBookingInput,
  type MoveSpotInput,
  type RemoveBookingInput,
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

/** The activity row a write recorded, or undefined when it changed nothing (spec 0007). */
function activityIdOf(data: unknown): string | undefined {
  const id = text(data, "activity_id");
  return id === "" || id === "null" ? undefined : id;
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

/** An admin add's result: the booking, the person booked, and whether they were already known. */
export type PlayerAdded = {
  readonly bookingId: string;
  readonly personId: string;
  readonly existingPerson: boolean;
  /** The recorded change, for the quick undo toast (spec 0007, AC-12). */
  readonly activityId: string | undefined;
};

/**
 * Adds a club member or a walk up to a spot (spec 0006, AC-13), for the
 * owner or a helper with the bookings power, before or after kickoff until
 * the game ends. A typed phone is checked like sign in; when it belongs to
 * someone, the save books that person and says so in existingPerson.
 */
export async function addPlayer(
  input: AddPlayerInput,
): Promise<ActionResult<PlayerAdded>> {
  const parsed = addPlayerSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  const caller = await getCaller();
  if (caller.kind !== "person") {
    return fail("not_signed_in");
  }

  const typed = parsed.data.phone;
  const phone =
    typed === undefined
      ? undefined
      : parseMobile(
          typed.country,
          typed.nationalNumber,
          (await getSignInSettings(caller)).allowedCountries,
        );
  if (phone !== undefined && !phone.ok) {
    return fail(phone.error);
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("admin_add_booking", {
    request_id: parsed.data.requestId,
    game_id: parsed.data.gameId,
    slot_no: parsed.data.slotNo,
    person_id: parsed.data.personId,
    walk_up_name: parsed.data.walkUpName,
    walk_up_phone: phone?.e164,
    expected_offer_id: parsed.data.expectedOfferId,
  });
  if (error) {
    return failFromDatabase(error, "addPlayer");
  }

  trackEvent("walkup_added");
  refreshGamePages(parsed.data.gameId);
  return ok({
    bookingId: text(data, "booking_id"),
    personId: text(data, "person_id"),
    existingPerson: text(data, "existing_person") === "true",
    activityId: activityIdOf(data),
  });
}

/**
 * Who holds a typed phone, for "This number is {name}" in the Add a player
 * dialog (AC-13). A read: the save decides again under the phone lock.
 */
export async function lookUpPhone(
  input: LookUpPhoneInput,
): Promise<ActionResult<{ readonly displayName: string } | undefined>> {
  const parsed = lookUpPhoneSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_phone");
  }
  const caller = await getCaller();
  if (caller.kind !== "person") {
    return fail("not_signed_in");
  }
  const phone = parseMobile(
    parsed.data.country,
    parsed.data.nationalNumber,
    (await getSignInSettings(caller)).allowedCountries,
  );
  if (!phone.ok) {
    return fail(phone.error);
  }
  const match = await findMemberByPhone(caller, phone.e164);
  return ok(
    match === undefined ? undefined : { displayName: match.displayName },
  );
}

/**
 * Moves any booking to another spot, or swaps it with the booking the admin
 * saw on a taken spot (AC-14). Charges never change.
 */
export async function moveBooking(input: MoveBookingInput): Promise<
  ActionResult<{
    readonly swapped: boolean;
    readonly activityId: string | undefined;
  }>
> {
  const parsed = moveBookingSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("admin_move_booking", {
    request_id: parsed.data.requestId,
    booking_id: parsed.data.bookingId,
    slot_no: parsed.data.slotNo,
    expected_holder_booking_id: parsed.data.expectedHolderBookingId,
    expected_offer_id: parsed.data.expectedOfferId,
  });
  if (error) {
    return failFromDatabase(error, "moveBooking");
  }

  trackEvent("booking_admin_moved");
  refreshGamePages(parsed.data.gameId);
  const swapped = text(data, "swapped_booking_id");
  return ok({
    swapped: swapped !== "" && swapped !== "null",
    activityId: activityIdOf(data),
  });
}

/**
 * Removes any booking (AC-15). Its charge is reversed in the same save, and
 * the spot opens.
 */
export async function removeBooking(
  input: RemoveBookingInput,
): Promise<ActionResult<{ readonly activityId: string | undefined }>> {
  const parsed = removeBookingSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("admin_remove_booking", {
    request_id: parsed.data.requestId,
    booking_id: parsed.data.bookingId,
  });
  if (error) {
    return failFromDatabase(error, "removeBooking");
  }

  trackEvent("booking_removed");
  refreshGamePages(parsed.data.gameId);
  return ok({ activityId: activityIdOf(data) });
}
