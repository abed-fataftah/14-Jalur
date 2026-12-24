import "server-only";
import { cache } from "react";
import { serverEnv } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

import {
  POWERS,
  type MemberStatus,
  type Position,
  type Power,
  type Role,
} from "@/lib/auth/roles";

export { POWERS };
export type { MemberStatus, Position, Power, Role };

/** A signed in caller with a person and a member row in the club. */
export type PersonCaller = {
  readonly kind: "person";
  readonly authUserId: string;
  readonly personId: string;
  readonly memberId: string;
  readonly clubId: string;
  readonly displayName: string;
  readonly favouritePosition: Position;
  /** The caller's own full phone, E.164. Shown only to the caller. */
  readonly phone: string | undefined;
  readonly locale: string;
  readonly role: Role;
  readonly status: MemberStatus;
  /** Live helper powers. Empty for the owner, who passes every check anyway. */
  readonly powers: readonly Power[];
};

/**
 * Who is asking, in a read. Every query function takes a Caller as its first
 * argument. "unfinished" proved a phone but has no member row yet: they
 * browse like a visitor and finish at step 3 of sign in.
 */
export type Caller =
  | { readonly kind: "visitor" }
  | {
      readonly kind: "unfinished";
      readonly authUserId: string;
      /** The verified phone claim, E.164. */
      readonly phone: string | undefined;
    }
  | PersonCaller;

export const VISITOR: Caller = { kind: "visitor" };

const ROLES: readonly Role[] = ["owner", "helper", "player"];
const STATUSES: readonly MemberStatus[] = [
  "active",
  "blocked",
  "merged",
  "removed",
];
const POSITIONS: readonly Position[] = [
  "keeper",
  "defender",
  "midfielder",
  "forward",
  "any",
];

function pick<T extends string>(
  list: readonly T[],
  value: string | null,
  fallback: T,
): T {
  return list.find((item) => item === value) ?? fallback;
}

/** Supabase Auth keeps a phone without its "+". Pure. */
export function e164FromAuth(phone: unknown): string | undefined {
  if (typeof phone !== "string" || phone.trim() === "") {
    return undefined;
  }
  return `+${phone.trim().replace(/^\+/, "")}`;
}

type MemberRow = {
  readonly id: string;
  readonly club_id: string;
  readonly display_name: string;
  readonly role: string;
  readonly status: string;
  readonly favourite_position: string | null;
};

/** The member row the club order picks: the default club's row, else the first. Pure. */
export function pickMember(
  members: readonly MemberRow[],
  defaultClubId: string,
): MemberRow | undefined {
  return (
    members.find((member) => member.club_id === defaultClubId) ?? members[0]
  );
}

/**
 * The one way to learn who is asking, cached once per request. It verifies
 * the token with getClaims() (never getSession(), which trusts the cookie),
 * then checks that the token's session still exists, so a signed out or
 * deleted sign in reads as a visitor at once. Role, status and powers come
 * from the database, never from the token.
 */
export const getCaller = cache(async (): Promise<Caller> => {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getClaims();
  const claims = data?.claims;

  if (error || !claims?.sub) {
    return VISITOR;
  }

  const admin = createSupabaseAdminClient();
  const sessionId =
    typeof claims.session_id === "string" ? claims.session_id : undefined;
  if (sessionId === undefined) {
    return VISITOR;
  }
  const alive = await admin
    .schema("api")
    .rpc("system_session_alive", { session_id: sessionId });
  if (alive.error) {
    throw new Error(`caller.session_check_failed: ${alive.error.code}`);
  }
  if (alive.data !== true) {
    return VISITOR;
  }

  return readSignedInCaller(claims.sub, e164FromAuth(claims.phone));
});

/**
 * The caller behind a sign in whose session is already known to be live:
 * a person when they have a member row, else unfinished. Used by getCaller
 * and by verifyCode right after the session is made.
 */
export async function readSignedInCaller(
  authUserId: string,
  phone: string | undefined,
): Promise<Caller> {
  const admin = createSupabaseAdminClient();
  const person = await admin
    .from("people")
    .select(
      "id, phone, locale, club_members (id, club_id, display_name, role, status, favourite_position)",
    )
    .eq("auth_user_id", authUserId)
    .maybeSingle();
  if (person.error) {
    throw new Error(`caller.person_read_failed: ${person.error.code}`);
  }

  const member =
    person.data === null
      ? undefined
      : pickMember(person.data.club_members, serverEnv().DEFAULT_CLUB_ID);

  if (person.data === null || member === undefined) {
    return { kind: "unfinished", authUserId, phone };
  }

  const role = pick(ROLES, member.role, "player");
  const status = pick(STATUSES, member.status, "active");
  const powers = role === "helper" ? await livePowers(member.id) : [];

  return {
    kind: "person",
    authUserId,
    personId: person.data.id,
    memberId: member.id,
    clubId: member.club_id,
    displayName: member.display_name,
    favouritePosition: pick(POSITIONS, member.favourite_position, "any"),
    phone: person.data.phone ?? undefined,
    locale: person.data.locale,
    role,
    status,
    powers,
  };
}

/** A helper's live powers in the order of POWERS. Unknown names are dropped. */
async function livePowers(memberId: string): Promise<readonly Power[]> {
  const { data, error } = await createSupabaseAdminClient()
    .from("helper_powers")
    .select("power")
    .eq("member_id", memberId)
    .is("revoked_at", null);
  if (error) {
    throw new Error(`caller.powers_read_failed: ${error.code}`);
  }
  const held = new Set(data.map((row) => row.power));
  return POWERS.filter((power) => held.has(power));
}
