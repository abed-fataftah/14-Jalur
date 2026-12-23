import "server-only";
import type { Caller } from "@/lib/auth/caller";
import { serverEnv } from "@/lib/env";
import { HOME_COUNTRY } from "@/lib/phone";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export type SignInChannel = "whatsapp" | "sms";

export type SignInSettings = {
  readonly allowedCountries: readonly string[];
  readonly channel: SignInChannel;
};

/**
 * The countries a sign in number may come from and the first channel a code
 * goes by. Open to everyone: it holds no personal data. The club is the
 * caller's club, else DEFAULT_CLUB_ID (spec 0001 club order).
 */
export async function getSignInSettings(
  caller: Caller,
): Promise<SignInSettings> {
  const env = serverEnv();
  const clubId = caller.kind === "person" ? caller.clubId : env.DEFAULT_CLUB_ID;
  const { data, error } = await createSupabaseAdminClient()
    .from("clubs")
    .select("allowed_phone_countries")
    .eq("id", clubId)
    .maybeSingle();

  if (error || !data) {
    throw new Error(`sign_in.settings_unavailable: ${error?.code ?? "no row"}`);
  }

  return {
    allowedCountries:
      data.allowed_phone_countries.length > 0
        ? data.allowed_phone_countries
        : [HOME_COUNTRY],
    channel: env.SIGN_IN_CHANNEL,
  };
}

/**
 * The display name of the record an unfinished caller's phone would take
 * over at step 3 (a record the owner entered, with no sign in), so the card
 * step can show it filled in. Undefined for anyone else.
 */
export async function getClaimableRecord(
  caller: Caller,
): Promise<string | undefined> {
  if (caller.kind !== "unfinished" || caller.phone === undefined) {
    return undefined;
  }
  const { data, error } = await createSupabaseAdminClient()
    .from("people")
    .select(
      "id, club_members!club_members_person_id_fkey (club_id, display_name, status)",
    )
    .eq("phone", caller.phone)
    .is("auth_user_id", null)
    .is("merged_into_id", null)
    .is("removed_at", null)
    .maybeSingle();
  if (error) {
    throw new Error(`sign_in.claimable_read_failed: ${error.code}`);
  }
  const member = data?.club_members.find(
    (row) =>
      row.club_id === serverEnv().DEFAULT_CLUB_ID && row.status !== "removed",
  );
  return member?.display_name;
}

/** True when no person holds this phone (E.164). For a signed in person only. */
export async function isPhoneFree(
  caller: Caller,
  phone: string,
): Promise<boolean> {
  if (caller.kind !== "person") {
    return false;
  }
  const { data, error } = await createSupabaseAdminClient()
    .schema("api")
    .rpc("system_phone_free", { phone });
  if (error) {
    throw new Error(`sign_in.phone_free_failed: ${error.code}`);
  }
  return data === true;
}
