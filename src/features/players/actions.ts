"use server";

import { revalidatePath } from "next/cache";
import { fail, failFromDatabase, ok, type ActionResult } from "@/lib/errors";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  setHelperPowersSchema,
  setRoleSchema,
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
