import "server-only";
import { holdsPower } from "@/lib/auth/admin-gate";
import type { Caller } from "@/lib/auth/caller";
import { serverEnv } from "@/lib/env";
import { lastFour } from "@/lib/phone";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/** A player the owner can add to a game (spec 0006, AC-13). */
export type BookablePlayer = {
  readonly personId: string;
  readonly displayName: string;
  /** The last 4 digits of their phone, to tell two of the same name apart. */
  readonly last4: string | undefined;
  readonly kind: "account" | "walk_up" | "managed";
  /**
   * Set when their payer is blocked for money long overdue (spec 0008,
   * AC-39): what is owed and the day it became overdue. An admin booking
   * still goes through.
   */
  readonly owes:
    { readonly owedSen: number; readonly overdueSince: string } | undefined;
};

const KINDS: readonly BookablePlayer["kind"][] = [
  "account",
  "walk_up",
  "managed",
];

function bookingsHolder(caller: Caller): boolean {
  return caller.kind === "person" && holdsPower(caller, "bookings");
}

/**
 * The club's active members of kind account, walk up or managed, by name,
 * for the Add a player search (AC-13). Only for the owner and helpers with
 * the bookings power; empty for anyone else. No row cap: one club.
 */
export async function listBookablePlayers(
  caller: Caller,
): Promise<readonly BookablePlayer[]> {
  if (!bookingsHolder(caller)) {
    return [];
  }
  const admin = createSupabaseAdminClient();
  const clubId = serverEnv().DEFAULT_CLUB_ID;
  const [{ data, error }, blocked] = await Promise.all([
    admin
      .from("club_members")
      .select("person_id, display_name, member_kind, people (phone)")
      .eq("club_id", clubId)
      .eq("status", "active")
      .in("member_kind", [...KINDS])
      .order("display_name"),
    admin.schema("api").rpc("system_blocked_payers", { club_id: clubId }),
  ]);
  if (error) {
    throw new Error(`booking.players_failed: ${error.code}`);
  }
  if (blocked.error) {
    throw new Error(`booking.blocked_failed: ${blocked.error.code}`);
  }
  const owes = new Map(
    blocked.data.map((row) => [
      row.person_id,
      { owedSen: Number(row.owed_sen), overdueSince: row.overdue_since },
    ]),
  );
  return data.flatMap((row) => {
    const kind = KINDS.find((one) => one === row.member_kind);
    return kind === undefined
      ? []
      : [
          {
            personId: row.person_id,
            displayName: row.display_name,
            last4:
              row.people.phone === null
                ? undefined
                : lastFour(row.people.phone),
            kind,
            owes: owes.get(row.person_id),
          },
        ];
  });
}

/**
 * The person holding a phone (E.164) and their name in the club, for "This
 * number is {name}" (AC-13). Their club display name when they have a member
 * row, else their full name. Only for bookings holders; undefined for anyone
 * else and when no one holds the phone. The save decides again.
 */
export async function findMemberByPhone(
  caller: Caller,
  phone: string,
): Promise<
  { readonly personId: string; readonly displayName: string } | undefined
> {
  if (!bookingsHolder(caller)) {
    return undefined;
  }
  const { data, error } = await createSupabaseAdminClient()
    .from("people")
    .select("id, full_name, club_members (club_id, display_name)")
    .eq("phone", phone)
    .maybeSingle();
  if (error) {
    throw new Error(`booking.phone_lookup_failed: ${error.code}`);
  }
  if (data === null) {
    return undefined;
  }
  const member = data.club_members.find(
    (row) => row.club_id === serverEnv().DEFAULT_CLUB_ID,
  );
  return {
    personId: data.id,
    displayName: member?.display_name ?? data.full_name ?? "",
  };
}
