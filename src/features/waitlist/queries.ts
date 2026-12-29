import "server-only";
import { z } from "zod";
import type { Caller } from "@/lib/auth/caller";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { WaitlistSettings } from "./schemas";

/** Why the caller can't join right now (spec 0010, AC-1). */
export type CannotJoinReason =
  "payment_overdue" | "member_blocked" | "payer_not_a_member" | "spot_free";

/** A spot held for the caller (AC-27). */
export type MyOffer = {
  readonly slotNo: number;
  readonly priceSen: number;
  readonly expiresAt: string;
  /** Seconds left by the database clock when this was read. */
  readonly secondsLeft: number;
};

/** One name on the waitlist, in queue order. */
export type WaitlistName = {
  readonly rank: number;
  readonly name: string;
  readonly isYou: boolean;
};

/** A game's waitlist as the game page shows it to this caller (AC-27). */
export type WaitlistView = {
  readonly count: number;
  /** Empty unless the caller has an active member row in the club. */
  readonly entries: readonly WaitlistName[];
  /** The caller's own number, when they are waiting. */
  readonly myRank: number | undefined;
  readonly canJoin: boolean;
  readonly cannotJoinReason: CannotJoinReason | undefined;
  /** What the caller's payer owes, with cannotJoinReason payment_overdue. */
  readonly owedSen: number | undefined;
  readonly offer: MyOffer | undefined;
  /** Every slot held by a live offer, the caller's own included. */
  readonly offeredSlots: readonly number[];
};

const whole = z.number().int().nonnegative();

const viewSchema = z.object({
  count: whole,
  entries: z.array(
    z.object({ rank: whole, name: z.string(), is_you: z.boolean() }),
  ),
  my_rank: whole.nullable(),
  can_join: z.boolean(),
  cannot_join_reason: z
    .enum([
      "payment_overdue",
      "member_blocked",
      "payer_not_a_member",
      "spot_free",
    ])
    .nullable(),
  owed_sen: whole.nullable(),
  offer: z
    .object({
      slot_no: whole,
      price_sen: whole,
      expires_at: z.string(),
      seconds_left: whole,
    })
    .nullable(),
  offered_slots: z.array(whole),
});

const EMPTY: WaitlistView = {
  count: 0,
  entries: [],
  myRank: undefined,
  canJoin: false,
  cannotJoinReason: undefined,
  owedSen: undefined,
  offer: undefined,
  offeredSlots: [],
};

function api() {
  return createSupabaseAdminClient().schema("api");
}

/**
 * A game's waitlist for its page (AC-27). Postgres decides who sees names:
 * active members of the club. Visitors and everyone else get the count, and
 * whether the Join button shows (AC-3).
 */
export async function getWaitlist(
  caller: Caller,
  gameId: string,
): Promise<WaitlistView> {
  const { data, error } = await api().rpc("system_waitlist_view", {
    // A visitor has no person; the function reads null as "nobody".
    viewer_person_id: (caller.kind === "person"
      ? caller.personId
      : null) as string,
    game_id: gameId,
  });
  if (error) {
    throw new Error(`waitlist.view_failed: ${error.code}`);
  }
  if (data === null) {
    return EMPTY;
  }
  const view = viewSchema.parse(data);
  return {
    count: view.count,
    entries: view.entries.map((row) => ({
      rank: row.rank,
      name: row.name,
      isYou: row.is_you,
    })),
    myRank: view.my_rank ?? undefined,
    canJoin: view.can_join,
    cannotJoinReason: view.cannot_join_reason ?? undefined,
    owedSen: view.owed_sen ?? undefined,
    offer:
      view.offer === null
        ? undefined
        : {
            slotNo: view.offer.slot_no,
            priceSen: view.offer.price_sen,
            expiresAt: view.offer.expires_at,
            secondsLeft: view.offer.seconds_left,
          },
    offeredSlots: view.offered_slots,
  };
}

/** The one state an owner's queue row shows, first match wins (AC-17). */
export type WaitingState =
  | { readonly kind: "offered"; readonly until: string }
  | { readonly kind: "noPhone" }
  | { readonly kind: "owes"; readonly owedSen: number }
  | { readonly kind: "messageFailed" }
  | { readonly kind: "noAnswer" }
  | undefined;

/** One person on the owner's queue (AC-17). */
export type WaitingRow = {
  readonly entryId: string;
  readonly personId: string;
  readonly rank: number;
  readonly name: string;
  readonly last4: string | undefined;
  readonly walkUp: boolean;
  readonly state: WaitingState;
};

/** A spot held by a live offer, and for whom. Admins only. */
export type OfferedSpot = {
  readonly slotNo: number;
  readonly offerId: string;
  readonly personId: string;
  readonly name: string;
};

export type WaitlistQueue = {
  readonly rows: readonly WaitingRow[];
  readonly offers: readonly OfferedSpot[];
};

const queueRowSchema = z.object({
  entry_id: z.uuid(),
  person_id: z.uuid(),
  rank: whole,
  name: z.string(),
  last4: z.string().nullable(),
  walk_up: z.boolean().nullable(),
  offered_until: z.string().nullable(),
  reachable: z.boolean(),
  owed_sen: whole.nullable(),
  last_offer: z.string().nullable(),
});

const queueSchema = z.object({
  rows: z.array(queueRowSchema),
  offers: z.array(
    z.object({
      slot_no: whole,
      offer_id: z.uuid(),
      person_id: z.uuid(),
      name: z.string(),
    }),
  ),
});

/** The state a queue row shows: the first that applies, in the AC-17 order. Pure. */
export function waitingState(
  row: Pick<
    z.infer<typeof queueRowSchema>,
    "offered_until" | "reachable" | "owed_sen" | "last_offer"
  >,
): WaitingState {
  if (row.offered_until !== null) {
    return { kind: "offered", until: row.offered_until };
  }
  if (!row.reachable) {
    return { kind: "noPhone" };
  }
  if (row.owed_sen !== null) {
    return { kind: "owes", owedSen: row.owed_sen };
  }
  if (row.last_offer === "undelivered") {
    return { kind: "messageFailed" };
  }
  return row.last_offer === "lapsed" ? { kind: "noAnswer" } : undefined;
}

/**
 * The queue and the offered spots for the owner game view (AC-17, AC-21).
 * Postgres answers only the owner and helpers with games or bookings;
 * anyone else gets an empty queue.
 */
export async function getWaitlistQueue(
  caller: Caller,
  gameId: string,
): Promise<WaitlistQueue> {
  if (caller.kind !== "person") {
    return { rows: [], offers: [] };
  }
  const { data, error } = await api().rpc("system_waitlist_queue", {
    viewer_person_id: caller.personId,
    game_id: gameId,
  });
  if (error) {
    throw new Error(`waitlist.queue_failed: ${error.code}`);
  }
  if (data === null) {
    return { rows: [], offers: [] };
  }
  const queue = queueSchema.parse(data);
  return {
    rows: queue.rows.map((row) => ({
      entryId: row.entry_id,
      personId: row.person_id,
      rank: row.rank,
      name: row.name,
      last4: row.last4 ?? undefined,
      walkUp: row.walk_up === true,
      state: waitingState(row),
    })),
    offers: queue.offers.map((offer) => ({
      slotNo: offer.slot_no,
      offerId: offer.offer_id,
      personId: offer.person_id,
      name: offer.name,
    })),
  };
}

/** Whether the caller waits for a game, and if a spot is held for them (AC-27). */
export type WaitingKind = "waiting" | "offered";

/** The games the caller is waiting for, for the games list chips (AC-27). */
export async function listMyWaiting(
  caller: Caller,
): Promise<ReadonlyMap<string, WaitingKind>> {
  if (caller.kind !== "person") {
    return new Map();
  }
  const { data, error } = await createSupabaseAdminClient()
    .from("waitlist_entries")
    .select("game_id, waitlist_offers (status)")
    .eq("person_id", caller.personId)
    .eq("status", "waiting");
  if (error) {
    throw new Error(`waitlist.mine_failed: ${error.code}`);
  }
  return new Map(
    data.map((row) => [
      row.game_id,
      row.waitlist_offers.some((offer) => offer.status === "live")
        ? "offered"
        : "waiting",
    ]),
  );
}

/** The club's waitlist settings (AC-25), for the owner only; undefined for anyone else. */
export async function waitlistSettings(
  caller: Caller,
): Promise<WaitlistSettings | undefined> {
  if (
    caller.kind !== "person" ||
    caller.role !== "owner" ||
    caller.status !== "active"
  ) {
    return undefined;
  }
  const { data, error } = await createSupabaseAdminClient()
    .from("clubs")
    .select("offer_minutes, rush_hours")
    .eq("id", caller.clubId)
    .single();
  if (error) {
    throw new Error(`waitlist.settings_failed: ${error.code}`);
  }
  return { offerMinutes: data.offer_minutes, rushHours: data.rush_hours };
}
