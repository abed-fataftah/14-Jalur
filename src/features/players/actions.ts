"use server";

import { revalidatePath } from "next/cache";
import { getSignInSettings } from "@/features/sign-in/queries";
import { getCaller } from "@/lib/auth/caller";
import { fail, failFromDatabase, ok, type ActionResult } from "@/lib/errors";
import { logger, maskPhone } from "@/lib/logger";
import { parseMobile } from "@/lib/phone";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  movePhoneSchema,
  setHelperPowersSchema,
  setRoleSchema,
  type MovePhoneInput,
  type SetHelperPowersInput,
  type SetRoleInput,
} from "./schemas";

function playerPath(memberId: string): string {
  return `/admin/players/${memberId}`;
}

/**
 * Makes an active account member a helper or a player (owner only, checked
 * in app.set_role). Making a helper a player revokes all their live powers.
 */
export async function setRole(
  input: SetRoleInput,
): Promise<ActionResult<"player" | "helper">> {
  const parsed = setRoleSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("set_role", {
    request_id: parsed.data.requestId,
    member_id: parsed.data.memberId,
    role: parsed.data.role,
  });
  if (error) {
    return failFromDatabase(error, "setRole");
  }

  revalidatePath(playerPath(parsed.data.memberId));
  return ok(parsed.data.role);
}

/**
 * Sets a helper's live powers to exactly the list given (owner only,
 * checked in app.set_helper_powers). Powers not in the list are revoked.
 */
export async function setHelperPowers(
  input: SetHelperPowersInput,
): Promise<ActionResult<undefined>> {
  const parsed = setHelperPowersSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid_input");
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("set_helper_powers", {
    request_id: parsed.data.requestId,
    member_id: parsed.data.memberId,
    powers: [...parsed.data.powers],
  });
  if (error) {
    return failFromDatabase(error, "setHelperPowers");
  }

  revalidatePath(playerPath(parsed.data.memberId));
  return ok(undefined);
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
