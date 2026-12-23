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
