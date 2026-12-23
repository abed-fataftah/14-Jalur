import "server-only";
import { holdsPower, isOwner } from "@/lib/auth/admin-gate";
import { POWERS, type Caller, type Power, type Role } from "@/lib/auth/caller";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const PAGE_SIZE = 50;

export type MemberKind = "account" | "managed" | "guest" | "walk_up";
export type ListedStatus = "active" | "blocked" | "removed";

export type PlayerRow = {
  readonly memberId: string;
  readonly personId: string;
  readonly displayName: string;
  /** Only the last 4 digits ever reach a list (AC-18). */
  readonly last4: string | undefined;
  readonly kind: MemberKind;
  readonly role: Role;
  readonly status: ListedStatus;
};

/** Where the next page starts: the last row's name key and member id. */
export type PlayersCursor = { readonly key: string; readonly memberId: string };

export type PlayersPage = {
  readonly rows: readonly PlayerRow[];
  readonly next: PlayersCursor | undefined;
};

export type RoleChange = {
  readonly id: string;
  readonly oldRole: Role;
  readonly newRole: Role;
  readonly at: string;
};

export type LiveMerge = {
  readonly mergeId: string;
  readonly mergedDisplayName: string;
  readonly at: string;
};

export type PlayerDetail = PlayerRow & {
  readonly powers: readonly Power[];
  readonly roleChanges: readonly RoleChange[];
  readonly merges: readonly LiveMerge[];
  /** The full phone, for the owner only. */
  readonly phone: string | undefined;
};

const KINDS: readonly MemberKind[] = ["account", "managed", "guest", "walk_up"];
const ROLES: readonly Role[] = ["owner", "helper", "player"];
const STATUSES: readonly ListedStatus[] = ["active", "blocked", "removed"];

function oneOf<T extends string>(list: readonly T[], value: string): T {
  const found = list.find((item) => item === value);
  if (found === undefined) {
    throw new Error(`players.unexpected_value: ${value}`);
  }
  return found;
}

function mayListPlayers(
  caller: Caller,
): caller is Extract<Caller, { kind: "person" }> {
  return caller.kind === "person" && holdsPower(caller, "players");
}

/**
 * The club's players, 50 a page, by display name (AC-18: display name and
 * the last 4 digits only). A search of 1 to 4 digits matches the end of the
 * phone, anything else the name. "merge" leaves out the record being merged
 * into. For the owner and helpers with the players power; anyone else gets
 * an empty page.
 */
export async function listPlayers(
  caller: Caller,
  options: {
    readonly search: string | undefined;
    readonly cursor: PlayersCursor | undefined;
    readonly purpose: "list" | "merge";
    readonly exceptMemberId?: string;
  },
): Promise<PlayersPage> {
  if (!mayListPlayers(caller)) {
    return { rows: [], next: undefined };
  }

  const { data, error } = await createSupabaseAdminClient()
    .schema("api")
    .rpc("system_list_players", {
      club_id: caller.clubId,
      search: options.search ?? undefined,
      after_key: options.cursor?.key,
      after_member_id: options.cursor?.memberId,
      except_member_id:
        options.purpose === "merge" ? options.exceptMemberId : undefined,
      // One more than a page tells whether another page follows.
      max_rows: PAGE_SIZE + 1,
    });
  if (error) {
    throw new Error(`players.list_failed: ${error.code}`);
  }

  const page = data.slice(0, PAGE_SIZE);
  const last = page.at(-1);
  return {
    rows: page.map((row) => ({
      memberId: row.member_id,
      personId: row.person_id,
      displayName: row.display_name,
      last4: row.last4 ?? undefined,
      kind: oneOf(KINDS, row.member_kind),
      role: oneOf(ROLES, row.role),
      status: oneOf(STATUSES, row.status),
    })),
    next:
      data.length > PAGE_SIZE && last !== undefined
        ? { key: last.name_key, memberId: last.member_id }
        : undefined,
  };
}

/**
 * One player of the caller's club: the list fields, live powers, role
 * changes and live merges into them. The full phone only for the owner
 * (AC-18). Undefined when the caller may not see players or the member is
 * not in their club (or was merged away).
 */
export async function getPlayer(
  caller: Caller,
  memberId: string,
): Promise<PlayerDetail | undefined> {
  if (!mayListPlayers(caller)) {
    return undefined;
  }

  const admin = createSupabaseAdminClient();
  const member = await admin
    .from("club_members")
    .select(
      "id, person_id, display_name, member_kind, role, status, people!club_members_person_id_fkey (phone)",
    )
    .eq("id", memberId)
    .eq("club_id", caller.clubId)
    .neq("status", "merged")
    .maybeSingle();
  if (member.error) {
    throw new Error(`players.read_failed: ${member.error.code}`);
  }
  if (member.data === null) {
    return undefined;
  }

  const [powers, changes, merges] = await Promise.all([
    admin
      .from("helper_powers")
      .select("power")
      .eq("member_id", memberId)
      .is("revoked_at", null),
    admin
      .from("role_changes")
      .select("id, old_role, new_role, created_at")
      .eq("member_id", memberId)
      .order("created_at", { ascending: false }),
    admin
      .from("person_merges")
      .select("id, loser_person_id, created_at")
      .eq("winner_person_id", member.data.person_id)
      .is("undone_at", null)
      .order("created_at", { ascending: false }),
  ]);
  for (const result of [powers, changes, merges]) {
    if (result.error) {
      throw new Error(`players.read_failed: ${result.error.code}`);
    }
  }

  const loserIds = (merges.data ?? []).map((row) => row.loser_person_id);
  const losers =
    loserIds.length === 0
      ? { data: [], error: null }
      : await admin
          .from("club_members")
          .select("person_id, display_name")
          .eq("club_id", caller.clubId)
          .in("person_id", loserIds);
  if (losers.error) {
    throw new Error(`players.read_failed: ${losers.error.code}`);
  }
  const loserName = new Map(
    losers.data.map((row) => [row.person_id, row.display_name]),
  );

  const phone = member.data.people?.phone ?? undefined;
  const held = new Set((powers.data ?? []).map((row) => row.power));

  return {
    memberId: member.data.id,
    personId: member.data.person_id,
    displayName: member.data.display_name,
    last4: phone === undefined ? undefined : phone.slice(-4),
    kind: oneOf(KINDS, member.data.member_kind),
    role: oneOf(ROLES, member.data.role),
    status: oneOf(STATUSES, member.data.status),
    powers: POWERS.filter((power) => held.has(power)),
    roleChanges: (changes.data ?? []).map((row) => ({
      id: row.id,
      oldRole: oneOf(ROLES, row.old_role),
      newRole: oneOf(ROLES, row.new_role),
      at: row.created_at,
    })),
    merges: (merges.data ?? []).map((row) => ({
      mergeId: row.id,
      mergedDisplayName: loserName.get(row.loser_person_id) ?? "",
      at: row.created_at,
    })),
    phone: isOwner(caller) ? phone : undefined,
  };
}
