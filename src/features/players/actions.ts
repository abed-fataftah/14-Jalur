"use server";

import { revalidatePath } from "next/cache";
import { getSignInSettings } from "@/features/sign-in/queries";
import { getCaller } from "@/lib/auth/caller";
import { fail, failFromDatabase, ok, type ActionResult } from "@/lib/errors";
import { logger, maskPhone } from "@/lib/logger";
import { parseMobile } from "@/lib/phone";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  mergePeopleSchema,
  movePhoneSchema,
  undoMergeSchema,
  setHelperPowersSchema,
  setRoleSchema,
  type MergePeopleInput,
  type MovePhoneInput,
  type UndoMergeInput,
  type SetHelperPowersInput,
  type SetRoleInput,
} from "./schemas";

/** The activity row a write recorded, or undefined when it changed nothing (spec 0007). */
function activityIdOf(data: unknown): string | undefined {
  const id =
    typeof data === "object" && data !== null && "activity_id" in data
      ? data.activity_id
      : undefined;
  return typeof id === "string" && id !== "" ? id : undefined;
}

/** A role or power save: the activity row it recorded, for the quick undo. */
export type RoleSaved = { readonly activityId: string | undefined };

function playerPath(memberId: string): string {
  return `/admin/players/${memberId}`;
}

/**
 * Makes an active account member a helper or a player (owner only, checked
 * in app.set_role). Making a helper a player revokes all their live powers.
 * Returns the activity row it recorded (undefined when the role was already
 * that one), so the toast can offer Undo.
 */
export async function setRole(
  input: SetRoleInput,
): Promise<ActionResult<RoleSaved>> {
  const parsed = setRoleSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("set_role", {
    request_id: parsed.data.requestId,
    member_id: parsed.data.memberId,
    role: parsed.data.role,
  });
  if (error) {
    return failFromDatabase(error, "setRole");
  }

  revalidatePath(playerPath(parsed.data.memberId));
  return ok({ activityId: activityIdOf(data) });
}

/**
 * Sets a helper's live powers to exactly the list given (owner only,
 * checked in app.set_helper_powers). Powers not in the list are revoked.
 * Returns the activity row it recorded (undefined when the set was already
 * that one), so the toast can offer Undo.
 */
export async function setHelperPowers(
  input: SetHelperPowersInput,
): Promise<ActionResult<RoleSaved>> {
  const parsed = setHelperPowersSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("set_helper_powers", {
    request_id: parsed.data.requestId,
    member_id: parsed.data.memberId,
    powers: [...parsed.data.powers],
  });
  if (error) {
    return failFromDatabase(error, "setHelperPowers");
  }

  revalidatePath(playerPath(parsed.data.memberId));
  return ok({ activityId: activityIdOf(data) });
}

/**
 * Moves a person's account to a new number after a lost phone (owner only,
 * checked in app.move_phone). The old sign in is deleted, so every session on
 * the lost phone ends at once. The person then signs in with the new number
 * and takes over their record. The country is checked here.
 */
export async function movePhone(
  input: MovePhoneInput,
): Promise<ActionResult<{ readonly last4: string }>> {
  const parsed = movePhoneSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_phone");
  }

  const caller = await getCaller();
  const settings = await getSignInSettings(caller);
  const phone = parseMobile(
    parsed.data.country,
    parsed.data.nationalNumber,
    settings.allowedCountries,
  );
  if (!phone.ok) {
    return fail(phone.error);
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("move_phone", {
    request_id: parsed.data.requestId,
    person_id: parsed.data.personId,
    phone: phone.e164,
  });
  if (error) {
    return failFromDatabase(error, "movePhone");
  }

  logger.info("players.phone_moved", { phone: maskPhone(phone.e164) });
  revalidatePath(playerPath(parsed.data.memberId));
  return ok({ last4: phone.e164.slice(-4) });
}

/**
 * Merges another record of the same person into the one kept (the owner, or
 * a helper with the players power within the limits app.merge_people
 * checks). Bookings and links move, and the balances join.
 */
export async function mergePeople(
  input: MergePeopleInput,
): Promise<ActionResult<{ readonly mergeId: string }>> {
  const parsed = mergePeopleSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("merge_people", {
    request_id: parsed.data.requestId,
    keep_person_id: parsed.data.keepPersonId,
    merge_person_id: parsed.data.mergePersonId,
  });
  if (error) {
    return failFromDatabase(error, "mergePeople");
  }

  revalidatePath(playerPath(parsed.data.memberId));
  revalidatePath("/admin/players");
  const mergeId =
    typeof data === "object" && data !== null && "merge_id" in data
      ? String(data.merge_id)
      : "";
  return ok({ mergeId });
}

/** Undoes a merge (owner only, checked in app.undo_merge). */
export async function undoMerge(
  input: UndoMergeInput,
): Promise<ActionResult<undefined>> {
  const parsed = undoMergeSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("undo_merge", {
    request_id: parsed.data.requestId,
    merge_id: parsed.data.mergeId,
  });
  if (error) {
    return failFromDatabase(error, "undoMerge");
  }

  revalidatePath(playerPath(parsed.data.memberId));
  revalidatePath("/admin/players");
  return ok(undefined);
}
