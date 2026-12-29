"use server";

import { revalidatePath } from "next/cache";
import { getCaller } from "@/lib/auth/caller";
import { fail, failFromDatabase, ok, type ActionResult } from "@/lib/errors";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { trackEvent } from "@/lib/track";
import {
  answerHandoverSchema,
  clearNoShowSchema,
  letOffSchema,
  markNoShowSchema,
  offerSpotSchema,
  saveCancelSettingsSchema,
  stopGameSchema,
  withdrawHandoverSchema,
  type AnswerHandoverInput,
  type ClearNoShowInput,
  type LetOffInput,
  type MarkNoShowInput,
  type OfferSpotInput,
  type SaveCancelSettingsInput,
  type StopGameInput,
  type WithdrawHandoverInput,
} from "./schemas";

/** The activity row a write recorded, or undefined when it changed nothing (spec 0007). */
function activityIdOf(data: unknown): string | undefined {
  const id =
    typeof data === "object" && data !== null && "activity_id" in data
      ? String((data as Record<string, unknown>).activity_id)
      : "";
  return id === "" || id === "null" ? undefined : id;
}

function whole(data: unknown, key: string): number {
  const value =
    typeof data === "object" && data !== null && key in data
      ? Number((data as Record<string, unknown>)[key])
      : Number.NaN;
  return Number.isSafeInteger(value) ? value : 0;
}

/** A visitor never reaches a wrapper: they get not_signed_in here. */
async function signedIn(): Promise<boolean> {
  return (await getCaller()).kind === "person";
}

/** The pages that show a game's bookings and money. */
function refreshGame(gameId: string): void {
  revalidatePath(`/admin/games/${gameId}`);
  revalidatePath(`/g/${gameId}`);
  revalidatePath("/admin/payments");
}

/**
 * Saves the club's cancel rules (spec 0011, AC-32), owner only: the free
 * leaving hours a new game starts with, the late rule and its percent, and
 * whether players may hand a spot to a friend. Only later games and later
 * drops use a new value.
 */
export async function saveCancelSettings(
  input: SaveCancelSettingsInput,
): Promise<ActionResult<{ readonly activityId: string | undefined }>> {
  const parsed = saveCancelSettingsSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("save_cancel_settings", {
    request_id: parsed.data.requestId,
    cancel_hours: parsed.data.settings.cancelHours,
    late_rule: parsed.data.settings.lateRule,
    late_part_percent: parsed.data.settings.latePartPercent,
    hand_over_on: parsed.data.settings.handOverOn,
  });
  if (error) {
    return failFromDatabase(error, "saveCancelSettings");
  }
  trackEvent("cancel_settings_saved");
  revalidatePath("/admin/settings/payments");
  return ok({ activityId: activityIdOf(data) });
}

/**
 * Marks an active booking as a no show during the 7 days after kickoff
 * (spec 0011, AC-10, AC-11), for the owner or a helper with bookings, never
 * on their own booking. A no show owes the full charge; with stillOwes off
 * the mark also lets them off, which needs payments over them.
 */
export async function markNoShow(
  input: MarkNoShowInput,
): Promise<ActionResult<{ readonly activityId: string | undefined }>> {
  const parsed = markNoShowSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("mark_no_show", {
    request_id: parsed.data.requestId,
    booking_id: parsed.data.bookingId,
    still_owes: parsed.data.stillOwes,
  });
  if (error) {
    return failFromDatabase(error, "markNoShow");
  }
  trackEvent("no_show_marked");
  refreshGame(parsed.data.gameId);
  return ok({ activityId: activityIdOf(data) });
}

/**
 * Takes a no show mark off (spec 0011, AC-10, AC-11). A charge that mark
 * let off comes back, at the stop price at most; one let off separately
 * stays let off.
 */
export async function clearNoShow(
  input: ClearNoShowInput,
): Promise<ActionResult<{ readonly activityId: string | undefined }>> {
  const parsed = clearNoShowSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("clear_no_show", {
    request_id: parsed.data.requestId,
    booking_id: parsed.data.bookingId,
  });
  if (error) {
    return failFromDatabase(error, "clearNoShow");
  }
  trackEvent("no_show_cleared");
  refreshGame(parsed.data.gameId);
  return ok({ activityId: activityIdOf(data) });
}

/**
 * Lets a late dropper or a no show off what they owe (spec 0011, AC-12),
 * with a reason, for the owner or a helper with payments over them, never
 * themself. Money they already paid becomes their payer's credit.
 */
export async function letOff(
  input: LetOffInput,
): Promise<ActionResult<{ readonly activityId: string | undefined }>> {
  const parsed = letOffSchema.safeParse(input);
  if (!parsed.success) {
    return fail(
      typeof input.reason === "string" && input.reason.trim() === ""
        ? "reason_required"
        : "invalid_input",
    );
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("let_off", {
    request_id: parsed.data.requestId,
    booking_id: parsed.data.bookingId,
    reason: parsed.data.reason,
  });
  if (error) {
    return failFromDatabase(error, "letOff");
  }
  trackEvent("charge_let_off");
  refreshGame(parsed.data.gameId);
  return ok({ activityId: activityIdOf(data) });
}

/**
 * Stops a game that started, or saves its price again, during the 7 days
 * (spec 0011, AC-16, AC-17): every live charge above the price drops to it,
 * worked out from what was owed before the first stop, and the rest becomes
 * credit. For the owner, or a helper with games and payments.
 */
export async function stopGame(input: StopGameInput): Promise<
  ActionResult<{
    readonly activityId: string | undefined;
    readonly changedCount: number;
  }>
> {
  const parsed = stopGameSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("stop_game", {
    request_id: parsed.data.requestId,
    game_id: parsed.data.gameId,
    expected_version: parsed.data.version,
    price_sen: parsed.data.priceSen,
  });
  if (error) {
    return failFromDatabase(error, "stopGame");
  }
  trackEvent("game_stopped");
  refreshGame(parsed.data.gameId);
  return ok({
    activityId: activityIdOf(data),
    changedCount: whole(data, "changed_count"),
  });
}

/**
 * Offers the caller's spot to one active member (spec 0011, AC-25), when
 * the club allows hand overs, until kickoff. The caller keeps the spot and
 * the bill until the friend accepts. One waiting offer per booking, at most
 * five per player per game.
 */
export async function offerSpot(
  input: OfferSpotInput,
): Promise<ActionResult<{ readonly activityId: string | undefined }>> {
  const parsed = offerSpotSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("offer_spot", {
    request_id: parsed.data.requestId,
    game_id: parsed.data.gameId,
    to_person_id: parsed.data.toPersonId,
  });
  if (error) {
    return failFromDatabase(error, "offerSpot");
  }
  trackEvent("handover_offered");
  revalidatePath(`/g/${parsed.data.gameId}`);
  return ok({ activityId: activityIdOf(data) });
}

/** Takes back the caller's offer that still waits (spec 0011, AC-25). */
export async function withdrawHandover(
  input: WithdrawHandoverInput,
): Promise<ActionResult<{ readonly activityId: string | undefined }>> {
  const parsed = withdrawHandoverSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("withdraw_handover", {
    request_id: parsed.data.requestId,
    handover_id: parsed.data.handoverId,
  });
  if (error) {
    return failFromDatabase(error, "withdrawHandover");
  }
  trackEvent("handover_withdrawn");
  revalidatePath(`/g/${parsed.data.gameId}`);
  return ok({ activityId: activityIdOf(data) });
}

/**
 * The friend's answer to an offer (spec 0011, AC-26). Yes runs the usual
 * booking checks, then ends the first booking with its charge reversed and
 * books the friend on that spot for the same amount and free leaving time.
 * A refused check is shown only to the friend; the offer keeps waiting.
 */
export async function answerHandover(
  input: AnswerHandoverInput,
): Promise<ActionResult<{ readonly activityId: string | undefined }>> {
  const parsed = answerHandoverSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if (!(await signedIn())) {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("answer_handover", {
    request_id: parsed.data.requestId,
    handover_id: parsed.data.handoverId,
    accept: parsed.data.accept,
  });
  if (error) {
    return failFromDatabase(error, "answerHandover");
  }
  trackEvent("handover_answered", {
    answer: parsed.data.accept ? "yes" : "no",
  });
  refreshGame(parsed.data.gameId);
  revalidatePath("/");
  return ok({ activityId: activityIdOf(data) });
}
