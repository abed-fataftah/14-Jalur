"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSignInSettings } from "@/features/sign-in/queries";
import { getCaller } from "@/lib/auth/caller";
import { fail, failFromDatabase, ok, type ActionResult } from "@/lib/errors";
import { parseMobile } from "@/lib/phone";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { trackEvent } from "@/lib/track";
import {
  addWaitingSchema,
  moveWaitingSchema,
  removeWaitingSchema,
  saveWaitlistSettingsSchema,
  waitlistGameSchema,
  type AddWaitingInput,
  type MoveWaitingInput,
  type RemoveWaitingInput,
  type SaveWaitlistSettingsInput,
  type WaitlistGameInput,
} from "./schemas";

const recordedSchema = z.object({ activity_id: z.uuid().nullable() });

function activityIdOf(data: unknown): string | undefined {
  return recordedSchema.parse(data).activity_id ?? undefined;
}

function refreshGamePages(gameId: string): void {
  revalidatePath("/");
  revalidatePath(`/g/${gameId}`);
  revalidatePath(`/admin/games/${gameId}`);
}

/**
 * Puts the caller last on the waitlist of a game with no spot they can take
 * (spec 0010, AC-1). The request id is made at the gesture and sent again
 * by Retry, so a retry joins once.
 */
export async function joinWaitlist(
  input: WaitlistGameInput,
): Promise<ActionResult<undefined>> {
  const parsed = waitlistGameSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if ((await getCaller()).kind !== "person") {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("join_waitlist", {
    request_id: parsed.data.requestId,
    game_id: parsed.data.gameId,
  });
  if (error) {
    return failFromDatabase(error, "joinWaitlist");
  }
  trackEvent("waitlist_joined");
  refreshGamePages(parsed.data.gameId);
  return ok(undefined);
}

/**
 * Takes the caller off the waitlist (AC-2). While a spot is held for them
 * this is "No thanks": the spot passes on in the same save (AC-8).
 */
export async function leaveWaitlist(
  input: WaitlistGameInput,
): Promise<ActionResult<undefined>> {
  const parsed = waitlistGameSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if ((await getCaller()).kind !== "person") {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("leave_waitlist", {
    request_id: parsed.data.requestId,
    game_id: parsed.data.gameId,
  });
  if (error) {
    return failFromDatabase(error, "leaveWaitlist");
  }
  trackEvent("waitlist_left");
  refreshGamePages(parsed.data.gameId);
  return ok(undefined);
}

const addedSchema = z.object({ existing_person: z.boolean() });

/**
 * Puts a club member or a walk up at the end of the waitlist (AC-19), for
 * the owner or a helper with the bookings power. A typed phone is checked
 * like sign in; when it belongs to someone, that person waits.
 */
export async function addWaiting(input: AddWaitingInput): Promise<
  ActionResult<{
    readonly existingPerson: boolean;
    readonly activityId: string | undefined;
  }>
> {
  const parsed = addWaitingSchema.safeParse(input);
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
  const { data, error } = await supabase.rpc("admin_add_waiting", {
    request_id: parsed.data.requestId,
    game_id: parsed.data.gameId,
    person_id: parsed.data.personId,
    walk_up_name: parsed.data.walkUpName,
    walk_up_phone: phone?.e164,
  });
  if (error) {
    return failFromDatabase(error, "addWaiting");
  }
  trackEvent("waitlist_joined");
  refreshGamePages(parsed.data.gameId);
  return ok({
    existingPerson: addedSchema.parse(data).existing_person,
    activityId: activityIdOf(data),
  });
}

/** Moves a waiting person in front of another, or last (AC-18). Offers already out stay as they are. */
export async function moveWaiting(
  input: MoveWaitingInput,
): Promise<ActionResult<undefined>> {
  const parsed = moveWaitingSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if ((await getCaller()).kind !== "person") {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("admin_move_waiting", {
    request_id: parsed.data.requestId,
    entry_id: parsed.data.entryId,
    before_entry_id: parsed.data.beforeEntryId,
  });
  if (error) {
    return failFromDatabase(error, "moveWaiting");
  }
  refreshGamePages(parsed.data.gameId);
  return ok(undefined);
}

/** Takes someone off the waitlist and tells them (AC-20). Can be undone (AC-24). */
export async function removeWaiting(
  input: RemoveWaitingInput,
): Promise<ActionResult<{ readonly activityId: string | undefined }>> {
  const parsed = removeWaitingSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }
  if ((await getCaller()).kind !== "person") {
    return fail("not_signed_in");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("admin_remove_waiting", {
    request_id: parsed.data.requestId,
    entry_id: parsed.data.entryId,
  });
  if (error) {
    return failFromDatabase(error, "removeWaiting");
  }
  trackEvent("waitlist_left");
  refreshGamePages(parsed.data.gameId);
  return ok({ activityId: activityIdOf(data) });
}

/**
 * Saves the club's waitlist settings (AC-25), owner only: how long an offer
 * lasts (15 to 1440 minutes) and when everyone is told at once (0 to 48
 * hours before kickoff). Only new offers use a new time.
 */
export async function saveWaitlistSettings(
  input: SaveWaitlistSettingsInput,
): Promise<ActionResult<{ readonly activityId: string | undefined }>> {
  const parsed = saveWaitlistSettingsSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("save_waitlist_settings", {
    request_id: parsed.data.requestId,
    offer_minutes: parsed.data.settings.offerMinutes,
    rush_hours: parsed.data.settings.rushHours,
  });
  if (error) {
    return failFromDatabase(error, "saveWaitlistSettings");
  }
  revalidatePath("/admin/settings/payments");
  return ok({ activityId: activityIdOf(data) });
}
