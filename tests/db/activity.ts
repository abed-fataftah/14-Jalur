import { Client as PgClient } from "pg";
import { addDays, localParts } from "@/lib/game-time";
import { newPerson, newSignedInPerson, type Client } from "./accounts";
import { must, newClub, rid } from "./fixtures";

/**
 * Builders for the spec 0007 database tests: a club with a signed in owner
 * and a field, games made through create_game, bookings made through the
 * real wrappers, and direct reads of the record. The record is add only, so
 * every test makes its own club and never cleans up.
 */

const KL = "Asia/Kuala_Lumpur";

/** A direct database connection, for reads and for rows no wrapper writes yet. */
export function databaseClient(): PgClient {
  return new PgClient({
    connectionString:
      process.env.SUPABASE_DB_URL ??
      "postgresql://postgres:postgres@127.0.0.1:54422/postgres",
  });
}

/** The create_game arguments for a 7 a side game three days out. */
export function gameArgs(
  fieldId: string,
  options: { readonly priceSen?: number; readonly weekly?: boolean } = {},
) {
  return {
    request_id: rid(),
    field_id: fieldId,
    local_date: addDays(localParts(new Date(), KL).date, 3),
    local_start: "21:00",
    duration_minutes: 90,
    players_per_side: 7,
    formation: "2-3-1",
    player_limit: 14,
    price_sen: options.priceSen ?? 1500,
    positions_matter: false,
    repeat_weekly: options.weekly ?? false,
    keepers_open_hours: 24,
  };
}

/** A new club with a signed in owner and one field. */
export async function clubWithOwner() {
  const clubId = await newClub();
  const owner = await newSignedInPerson(clubId, { role: "owner" });
  const field = must(
    await owner.client.schema("api").rpc("add_field", {
      request_id: rid(),
      name: `Field ${rid().slice(0, 8)}`,
    }),
  ) as { field_id: string };
  return { clubId, owner, fieldId: field.field_id };
}

/** A game the owner made in the club. */
export async function newOwnerGame(
  owner: Client,
  fieldId: string,
  options: { readonly priceSen?: number; readonly weekly?: boolean } = {},
): Promise<string> {
  const game = must(
    await owner.schema("api").rpc("create_game", gameArgs(fieldId, options)),
  ) as { game_id: string };
  return game.game_id;
}

/** A club, its owner and one game. */
export async function clubWithGame(
  options: { readonly priceSen?: number } = {},
) {
  const club = await clubWithOwner();
  const gameId = await newOwnerGame(club.owner.client, club.fieldId, options);
  return { ...club, gameId };
}

/** Books a spot as the signed in client; gives the booking and its activity row. */
export async function book(
  client: Client,
  gameId: string,
  slot: number,
): Promise<{ readonly bookingId: string; readonly activityId: string }> {
  const data = must(
    await client.schema("api").rpc("book_spot", {
      request_id: rid(),
      game_id: gameId,
      slot_no: slot,
    }),
  ) as { booking_id: string; activity_id: string };
  return { bookingId: data.booking_id, activityId: data.activity_id };
}

/** Removes a booking as an admin; gives the booking_ended row. */
export async function adminRemove(
  client: Client,
  bookingId: string,
): Promise<string> {
  const data = must(
    await client.schema("api").rpc("admin_remove_booking", {
      request_id: rid(),
      booking_id: bookingId,
    }),
  ) as { activity_id: string };
  return data.activity_id;
}

/** Calls api.undo_activity as the client, with a fresh request id unless one is given. */
export function undo(
  client: Client,
  activityId: string,
  options: { readonly reason?: string; readonly requestId?: string } = {},
) {
  return client.schema("api").rpc("undo_activity", {
    request_id: options.requestId ?? rid(),
    activity_id: activityId,
    reason: options.reason,
  });
}

/** A signed in helper of the club with these live powers. */
export async function newHelper(
  db: PgClient,
  clubId: string,
  powers: readonly string[],
) {
  const helper = await newSignedInPerson(clubId, { role: "helper" });
  for (const power of powers) {
    await db.query(
      "insert into public.helper_powers (club_id, member_id, power) values ($1, $2, $3)",
      [clubId, helper.memberId, power],
    );
  }
  return helper;
}

/** A signed in player of the club. */
export function newPlayer(clubId: string) {
  return newSignedInPerson(clubId);
}

/** A player of the club with no sign in. */
export function newOfflinePlayer(clubId: string) {
  return newPerson(clubId, { signedIn: false });
}

/** The spot a person holds in a game, or undefined when they hold none. */
export async function activeSlot(
  db: PgClient,
  gameId: string,
  personId: string,
): Promise<number | undefined> {
  const result = await db.query<{ slot_no: number }>(
    `select s.slot_no
       from public.bookings b
       join public.spots s on s.id = b.spot_id
      where b.game_id = $1 and b.person_id = $2 and b.status = 'active'`,
    [gameId, personId],
  );
  return result.rows[0]?.slot_no;
}

/** One activity row as stored. */
export type StoredActivity = {
  readonly id: string;
  readonly club_id: string;
  readonly action: string;
  readonly area: string;
  readonly actor_kind: string;
  readonly actor_person_id: string | null;
  readonly request_id: string | null;
  readonly game_id: string | null;
  readonly booking_id: string | null;
  readonly member_id: string | null;
  readonly charge_id: string | null;
  readonly payment_id: string | null;
  readonly before: Record<string, unknown>;
  readonly after: Record<string, unknown>;
  readonly reason: string | null;
  readonly undoes_activity_id: string | null;
  readonly imported: boolean;
};

/** An activity row by id. */
export async function activityRow(
  db: PgClient,
  id: string,
): Promise<StoredActivity | undefined> {
  const result = await db.query<StoredActivity>(
    "select * from public.activity where id = $1",
    [id],
  );
  return result.rows[0];
}

/** The undo row of an activity row, if it was undone. */
export async function undoRowOf(
  db: PgClient,
  id: string,
): Promise<StoredActivity | undefined> {
  const result = await db.query<StoredActivity>(
    "select * from public.activity where undoes_activity_id = $1",
    [id],
  );
  return result.rows[0];
}

/** The people linked to an activity row, sorted. */
export async function peopleOf(
  db: PgClient,
  id: string,
): Promise<readonly string[]> {
  const result = await db.query<{ person_id: string }>(
    "select person_id from public.activity_people where activity_id = $1 order by person_id",
    [id],
  );
  return result.rows.map((row) => row.person_id);
}

/** How many activity rows the club holds. */
export async function activityCount(
  db: PgClient,
  clubId: string,
): Promise<number> {
  const result = await db.query<{ n: number }>(
    "select count(*)::int as n from public.activity where club_id = $1",
    [clubId],
  );
  return result.rows[0]?.n ?? 0;
}

/**
 * Adds a record row by hand, for a shape no wrapper writes yet: a person's
 * money change (feature 8 adds that path), an imported row, a row by
 * "unknown". Insert is the one change the record allows.
 */
export async function insertActivity(
  db: PgClient,
  row: {
    readonly clubId: string;
    readonly action: string;
    readonly area: string;
    readonly actorKind: "person" | "system" | "unknown";
    readonly actorPersonId?: string;
    readonly gameId?: string;
    readonly chargeId?: string;
    readonly paymentId?: string;
    readonly before?: Record<string, unknown>;
    readonly after: Record<string, unknown>;
    readonly imported?: boolean;
    readonly people?: readonly string[];
  },
): Promise<string> {
  const result = await db.query<{ id: string }>(
    `insert into public.activity
       (club_id, action, area, actor_kind, actor_person_id, game_id, charge_id,
        payment_id, before, after, imported)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     returning id`,
    [
      row.clubId,
      row.action,
      row.area,
      row.actorKind,
      row.actorPersonId ?? null,
      row.gameId ?? null,
      row.chargeId ?? null,
      row.paymentId ?? null,
      row.before ?? {},
      row.after,
      row.imported ?? false,
    ],
  );
  const id = result.rows[0]?.id ?? "";
  for (const personId of row.people ?? []) {
    await db.query(
      "insert into public.activity_people (activity_id, person_id) values ($1, $2)",
      [id, personId],
    );
  }
  return id;
}
