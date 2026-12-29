import type { Client as PgClient } from "pg";
import { newPerson, newSignedInPerson, type Client } from "./accounts";
import { clubWithOwner, gameArgs, newOwnerGame } from "./activity";
import { systemClient } from "./clients";
import { must, rid } from "./fixtures";
import { moveKickoff, noticesOf, rolledBack, setQuietNow } from "./notices";

/**
 * Helpers for the spec 0010 database tests: a full game with people waiting,
 * the wrappers they use, and reads of the queue and the offers. The local
 * cron runs the minute tick against the same database, so anything that only
 * time changes is tried in `inGame`, a transaction that is rolled back.
 */

const system = systemClient();

type FullGameOptions = {
  readonly priceSen?: number;
  /** Hold the keeper spots for keepers until 24 hours before kickoff. */
  readonly positionsMatter?: boolean;
};

/**
 * A club with an owner, its field and a 7 a side game three days out with
 * all 14 spots booked. The club is in quiet hours, so messages stay waiting.
 */
export async function fullGame(db: PgClient, options: FullGameOptions = {}) {
  const club = await clubWithOwner();
  await setQuietNow(db, club.clubId, true);
  const { game_id: gameId } = must(
    await club.owner.client.schema("api").rpc("create_game", {
      ...gameArgs(club.fieldId, { priceSen: options.priceSen }),
      positions_matter: options.positionsMatter ?? false,
    }),
  ) as { game_id: string };
  await db.query(
    `with seats as (
       select id as spot_id, gen_random_uuid() as person_id, slot_no
         from public.spots where game_id = $2 and status = 'open'
     ), made as (
       insert into public.people (id, full_name)
       select person_id, 'Seat ' || slot_no from seats
     ), joined as (
       insert into public.club_members (club_id, person_id, member_kind, display_name)
       select $1, person_id, 'walk_up', 'Seat ' || slot_no from seats
     )
     insert into public.bookings (club_id, game_id, spot_id, person_id, booked_by_person_id)
     select $1, $2, spot_id, person_id, $3 from seats`,
    [club.clubId, gameId, club.owner.personId],
  );
  return { ...club, gameId };
}

export type FullGame = Awaited<ReturnType<typeof fullGame>>;

/** The active booking on a slot. */
export async function bookingOn(
  db: PgClient,
  gameId: string,
  slotNo: number,
): Promise<string> {
  const result = await db.query<{ id: string }>(
    `select b.id from public.bookings b join public.spots s on s.id = b.spot_id
      where b.game_id = $1 and s.slot_no = $2 and b.status = 'active'`,
    [gameId, slotNo],
  );
  return result.rows[0]?.id ?? "";
}

/** The owner removes whoever holds a slot; gives the activity row. */
export async function freeSlot(
  db: PgClient,
  game: FullGame,
  slotNo: number,
): Promise<string> {
  const removed = must(
    await game.owner.client.schema("api").rpc("admin_remove_booking", {
      request_id: rid(),
      booking_id: await bookingOn(db, game.gameId, slotNo),
    }),
  ) as { activity_id: string };
  return removed.activity_id;
}

export function join(client: Client, gameId: string, requestId = rid()) {
  return client
    .schema("api")
    .rpc("join_waitlist", { request_id: requestId, game_id: gameId });
}

export function leaveQueue(client: Client, gameId: string, requestId = rid()) {
  return client
    .schema("api")
    .rpc("leave_waitlist", { request_id: requestId, game_id: gameId });
}

export function bookSpot(client: Client, gameId: string, slotNo?: number) {
  return client
    .schema("api")
    .rpc("book_spot", { request_id: rid(), game_id: gameId, slot_no: slotNo });
}

export function addWaiting(
  client: Client,
  gameId: string,
  who: {
    readonly person_id?: string;
    readonly walk_up_name?: string;
    readonly walk_up_phone?: string;
  },
) {
  return client
    .schema("api")
    .rpc("admin_add_waiting", { request_id: rid(), game_id: gameId, ...who });
}

/** The owner books someone on a slot, naming the offer they saw if any. */
export function adminBook(
  client: Client,
  gameId: string,
  slotNo: number,
  personId: string,
  expectedOfferId?: string,
) {
  return client.schema("api").rpc("admin_add_booking", {
    request_id: rid(),
    game_id: gameId,
    slot_no: slotNo,
    person_id: personId,
    expected_offer_id: expectedOfferId,
  });
}

/** Someone the owner put last on the waitlist. No sign in, a phone by default. */
export async function waiter(
  game: FullGame,
  options: Parameters<typeof newPerson>[1] = {},
) {
  const person = await newPerson(game.clubId, { signedIn: false, ...options });
  const added = must(
    await addWaiting(game.owner.client, game.gameId, {
      person_id: person.personId,
    }),
  ) as { entry_id: string };
  return { ...person, entryId: added.entry_id };
}

/** A signed in player who joined the waitlist themselves. */
export async function signedInWaiter(game: FullGame) {
  const player = await newSignedInPerson(game.clubId);
  const joined = must(await join(player.client, game.gameId)) as {
    entry_id: string;
  };
  return { ...player, entryId: joined.entry_id };
}

/** Everyone waiting, in the order the queue shows them. */
export async function queueOf(
  db: PgClient,
  gameId: string,
): Promise<readonly string[]> {
  const result = await db.query<{ person_id: string }>(
    "select person_id from app.waitlist_ranks($1) order by rank",
    [gameId],
  );
  return result.rows.map((row) => row.person_id);
}

export type StoredOffer = {
  readonly id: string;
  readonly entry_id: string;
  readonly person_id: string;
  readonly slot_no: number;
  readonly status: string;
  readonly answered_via: string | null;
  readonly expires_at: Date;
  readonly created_at: Date;
};

/** A game's offers, oldest first, of one status when given. */
export async function offersOf(
  db: PgClient,
  gameId: string,
  status?: string,
): Promise<readonly StoredOffer[]> {
  const result = await db.query<StoredOffer>(
    `select o.*, e.person_id, s.slot_no
       from public.waitlist_offers o
       join public.waitlist_entries e on e.id = o.entry_id
       join public.spots s on s.id = o.spot_id
      where o.game_id = $1 and ($2::text is null or o.status = $2)
      order by o.created_at, s.slot_no`,
    [gameId, status ?? null],
  );
  return result.rows;
}

/** Live offers as "person on slot" pairs, by slot. */
export async function liveOffers(db: PgClient, gameId: string) {
  return (await offersOf(db, gameId, "live"))
    .map((offer) => ({ personId: offer.person_id, slotNo: offer.slot_no }))
    .toSorted((a, b) => a.slotNo - b.slotNo);
}

/** The one live offer of a game; fails when there is not exactly one. */
export async function onlyOffer(
  db: PgClient,
  gameId: string,
): Promise<StoredOffer> {
  const offers = await offersOf(db, gameId, "live");
  const offer = offers[0];
  if (offer === undefined || offers.length !== 1) {
    throw new Error(`expected one live offer, found ${offers.length}`);
  }
  return offer;
}

/** The status a waiting place ended with, or "waiting". */
export async function entryStatus(
  db: PgClient,
  entryId: string,
): Promise<string | undefined> {
  const result = await db.query<{ status: string }>(
    "select status from public.waitlist_entries where id = $1",
    [entryId],
  );
  return result.rows[0]?.status;
}

/** Who got a notice of this kind in the club, sorted. */
export async function toldOf(
  db: PgClient,
  clubId: string,
  kind: string,
): Promise<readonly string[]> {
  return (await noticesOf(db, clubId, kind))
    .map((notice) => notice.person_id)
    .toSorted();
}

/**
 * Runs the work in a transaction that holds the game and is rolled back.
 * Holding the game first waits out a minute tick, so the sweep in the work
 * never skips the game as busy.
 */
export function inGame<T>(
  db: PgClient,
  gameId: string,
  work: () => Promise<T>,
): Promise<T> {
  return rolledBack(db, async () => {
    await db.query("select 1 from public.games where id = $1 for update", [
      gameId,
    ]);
    return work();
  });
}

/** The waitlist part of the minute tick, now or at a chosen moment. */
export async function sweep(db: PgClient, at?: Date): Promise<void> {
  await db.query("select app.waitlist_sweep(coalesce($1, clock_timestamp()))", [
    at ?? null,
  ]);
}

/** In `inGame` only: the offer's message went out and its time ran out. */
export async function runOut(db: PgClient, offerId: string): Promise<void> {
  await setOfferMessage(db, offerId, "sent");
  await db.query(
    "update public.waitlist_offers set expires_at = clock_timestamp() - interval '1 second' where id = $1",
    [offerId],
  );
}

/** In `inGame` only: how far the offer's message got. */
export async function setOfferMessage(
  db: PgClient,
  offerId: string,
  status: string,
): Promise<void> {
  await db.query(
    `update public.notices
        set whatsapp_status = $2,
            failure_reason = case when $2 = 'failed' then 'unknown' end
      where dedupe_key = 'waitlist_offer:' || $1`,
    [offerId, status],
  );
}

/** How far the offer's own message got. */
export async function offerMessage(
  db: PgClient,
  offerId: string,
): Promise<string | undefined> {
  const result = await db.query<{ whatsapp_status: string }>(
    "select whatsapp_status from public.notices where dedupe_key = 'waitlist_offer:' || $1",
    [offerId],
  );
  return result.rows[0]?.whatsapp_status;
}

/** Kickoff is now three hours away, inside the 6 hour rush window. */
export function startRush(db: PgClient, gameId: string): Promise<void> {
  return moveKickoff(db, gameId, new Date(Date.now() + 3 * 3_600_000));
}

/** Leaves the person with a game 20 days ago that is still unpaid. */
export async function oweOldGame(
  db: PgClient,
  game: FullGame,
  personId: string,
): Promise<void> {
  const oldGame = await newOwnerGame(game.owner.client, game.fieldId);
  must(await adminBook(game.owner.client, oldGame, 2, personId));
  await moveKickoff(db, oldGame, new Date(Date.now() - 20 * 86_400_000));
}

/** The waitlist as the page reads it for this viewer; null is a visitor. */
export async function viewFor(gameId: string, personId: string | null) {
  return must(
    await system.schema("api").rpc("system_waitlist_view", {
      viewer_person_id: personId as string,
      game_id: gameId,
    }),
  ) as unknown as {
    readonly count: number;
    readonly entries: readonly {
      readonly rank: number;
      readonly name: string;
      readonly is_you: boolean;
    }[];
    readonly my_rank: number | null;
    readonly can_join: boolean;
    readonly cannot_join_reason: string | null;
    readonly owed_sen: number | null;
    readonly offer: {
      readonly slot_no: number;
      readonly price_sen: number;
      readonly expires_at: string;
      readonly seconds_left: number;
    } | null;
    readonly offered_slots: readonly number[];
  };
}
