import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import { TEST_CAPTCHA_TOKEN, systemClient, visitorClient } from "./clients";
import { SEED_CLUB_ID, must, randomPhone } from "./fixtures";

/**
 * Signed in people for the spec 0004 tests. The fixed test numbers allow one
 * code a minute, so these tests make each sign in with the secret key (a
 * confirmed phone and a password) and sign in by password. The session is a
 * real one: it has a session id, and api calls check that it is alive.
 */

const system = systemClient();
const PASSWORD = "test-password-0004";

type Role = "owner" | "helper" | "player";
type Kind = "account" | "managed" | "guest" | "walk_up";
type Status = "active" | "blocked";

export type Client = SupabaseClient<Database>;

/** A short unique name made of letters and digits, as display names allow. */
export function uniqueName(prefix: string): string {
  return `${prefix} ${crypto.randomUUID().slice(0, 8)}`;
}

/** A sign in (auth user) with a confirmed phone and no person yet. */
export async function newSignIn(
  phone: string = randomPhone(),
): Promise<{ readonly authUserId: string; readonly phone: string }> {
  const created = await system.auth.admin.createUser({
    phone: phone.slice(1),
    phone_confirm: true,
    password: PASSWORD,
  });
  if (created.error || !created.data.user) {
    throw created.error ?? new Error("no user");
  }
  return { authUserId: created.data.user.id, phone };
}

/** A browser client signed in with that phone. */
export async function signIn(phone: string): Promise<Client> {
  const client = visitorClient();
  const result = await client.auth.signInWithPassword({
    phone,
    password: PASSWORD,
    options: { captchaToken: TEST_CAPTCHA_TOKEN },
  });
  if (result.error) {
    throw result.error;
  }
  return client;
}

/** A client that sends this saved access token, as a stolen copy would. */
export function clientWithToken(accessToken: string): Client {
  return createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "",
    {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${accessToken}` } },
    },
  );
}

/** A member of the club with a person row and, for an account, a sign in. */
export async function newPerson(
  clubId: string,
  options: {
    readonly role?: Role;
    readonly kind?: Kind;
    readonly status?: Status;
    readonly displayName?: string;
    readonly phone?: string | null;
    readonly signedIn?: boolean;
    readonly responsiblePersonId?: string;
  } = {},
): Promise<{
  readonly personId: string;
  readonly memberId: string;
  readonly phone: string | undefined;
  readonly authUserId: string | undefined;
  readonly displayName: string;
}> {
  const kind = options.kind ?? "account";
  const signedIn = options.signedIn ?? kind === "account";
  const phone =
    options.phone === null ? undefined : (options.phone ?? randomPhone());
  const auth =
    signedIn && phone !== undefined ? await newSignIn(phone) : undefined;
  const displayName = options.displayName ?? uniqueName("Member");

  const person = must(
    await system
      .from("people")
      .insert({
        full_name: displayName,
        phone: phone ?? null,
        auth_user_id: auth?.authUserId ?? null,
        responsible_person_id: options.responsiblePersonId ?? null,
      })
      .select("id")
      .single(),
  );
  const member = must(
    await system
      .from("club_members")
      .insert({
        club_id: clubId,
        person_id: person.id,
        role: options.role ?? "player",
        member_kind: kind,
        status: options.status ?? "active",
        display_name: displayName,
      })
      .select("id")
      .single(),
  );
  return {
    personId: person.id,
    memberId: member.id,
    phone,
    authUserId: auth?.authUserId,
    displayName,
  };
}

/** A member with a sign in, and a client signed in as them. */
export async function newSignedInPerson(
  clubId: string,
  options: Parameters<typeof newPerson>[1] = {},
) {
  const person = await newPerson(clubId, { ...options, signedIn: true });
  const client = await signIn(person.phone ?? "");
  return { ...person, client };
}

/**
 * Removes the seed club rows a sign up test made, so the seed checks of spec
 * 0002 still count only the seed members. Rows with history stay.
 */
export async function forgetSeedClubMembers(
  personIds: readonly string[],
): Promise<void> {
  if (personIds.length === 0) {
    return;
  }
  await system
    .from("club_members")
    .delete()
    .eq("club_id", SEED_CLUB_ID)
    .in("person_id", [...personIds]);
}
