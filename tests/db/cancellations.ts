import { Client as PgClient } from "pg";
import { localParts } from "@/lib/game-time";
import { type Client } from "./accounts";
import { clubWithGame, newPlayer } from "./activity";
import { must, rid } from "./fixtures";
import { setQuietNow } from "./notices";

/**
 * Builders for the spec 0011 database tests (cancel rules, no shows and
 * credits). Writes go through the api wrappers; time passing is played by
 * moving a booking's free_until or a game's kickoff straight in the
 * database. Every test makes its own club, which starts in quiet hours so
 * no notice is sent mid test.
 */

const KL = "Asia/Kuala_Lumpur";

/** A quiet club with an owner, a paid game and two signed in players. */
export async function cancelClub(
  db: PgClient,
  options: { readonly priceSen?: number } = {},
) {
  const club = await clubWithGame({ priceSen: options.priceSen ?? 1500 });
  await setQuietNow(db, club.clubId, true);
  const ali = await newPlayer(club.clubId);
  const abu = await newPlayer(club.clubId);
  return { ...club, ali, abu };
}

/** Sets the club's cancel rules straight in the database. */
export async function setClubRules(
  db: PgClient,
  clubId: string,
  rules: {
    readonly lateRule?: "free_if_refilled" | "full" | "part";
    readonly latePartPercent?: number;
    readonly cancelHours?: number;
    readonly handOverOn?: boolean;
  },
): Promise<void> {
  await db.query(
    `update public.clubs
        set late_rule = coalesce($2, late_rule),
            late_part_percent = coalesce($3, late_part_percent),
            cancel_hours = coalesce($4, cancel_hours),
            hand_over_on = coalesce($5, hand_over_on)
      where id = $1`,
    [
      clubId,
      rules.lateRule ?? null,
      rules.latePartPercent ?? null,
      rules.cancelHours ?? null,
      rules.handOverOn ?? null,
    ],
  );
}

/** Ends a booking's free leaving time a second ago, as time passing would. */
export async function endFreeTime(
  db: PgClient,
  bookingId: string,
): Promise<void> {
  await db.query(
    "update public.bookings set free_until = now() - interval '1 second' where id = $1",
    [bookingId],
  );
}

/** Calls api.leave_game as the client; the raw result. */
export function leave(
  client: Client,
  gameId: string,
  acceptLate = false,
  requestId = rid(),
) {
  return client.schema("api").rpc("leave_game", {
    request_id: requestId,
    game_id: gameId,
    accept_late: acceptLate,
  });
}

/** Leaves late as the client, accepting the late drop. */
export async function dropLate(client: Client, gameId: string) {
  return must(await leave(client, gameId, true)) as {
    booking_id: string;
    late: boolean;
    owes_sen: number;
    activity_id: string;
  };
}

/** Runs the refill and come back settling for one game, as the minute sweep would. */
export async function settle(db: PgClient, gameId: string): Promise<number> {
  const result = await db.query<{ settled: number }>(
    "select app.settle_late_drops(g, now()) as settled from public.games g where g.id = $1",
    [gameId],
  );
  return result.rows[0]?.settled ?? 0;
}

/** One booking row as stored. */
export type StoredBooking = {
  readonly id: string;
  readonly person_id: string;
  readonly status: string;
  readonly free_until: Date;
  readonly late_drop_at: Date | null;
  readonly late_rule: string | null;
  readonly refilled_by_booking_id: string | null;
  readonly counts_as_refill: boolean;
  readonly hold_until: Date | null;
  readonly let_off_sen: number | null;
  readonly no_show_at: Date | null;
  readonly created_at: Date;
};

export async function bookingRow(
  db: PgClient,
  bookingId: string,
): Promise<StoredBooking> {
  const result = await db.query<StoredBooking>(
    "select * from public.bookings where id = $1",
    [bookingId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error(`no booking ${bookingId}`);
  }
  return row;
}

/** The amount of a booking's live charge, or undefined when it has none. */
export async function liveSen(
  db: PgClient,
  bookingId: string,
): Promise<number | undefined> {
  const result = await db.query<{ amount_sen: number }>(
    `select c.amount_sen from public.charges c
      where c.id = app.live_charge_id($1)`,
    [bookingId],
  );
  return result.rows[0]?.amount_sen;
}

/** The id of a booking's live charge, or undefined. */
export async function liveChargeId(
  db: PgClient,
  bookingId: string,
): Promise<string | undefined> {
  const result = await db.query<{ id: string | null }>(
    "select app.live_charge_id($1) as id",
    [bookingId],
  );
  return result.rows[0]?.id ?? undefined;
}

/** Moves the kickoff to this many minutes from now (minus is in the past). */
export async function kickoffIn(
  db: PgClient,
  gameId: string,
  minutes: number,
): Promise<void> {
  await db.query(
    "update public.games set starts_at = date_trunc('second', now()) + make_interval(mins => $2) where id = $1",
    [gameId, minutes],
  );
}

/** The game's version, for the writes that check it. */
export async function versionOf(db: PgClient, gameId: string): Promise<number> {
  const result = await db.query<{ version: number }>(
    "select version from public.games where id = $1",
    [gameId],
  );
  return result.rows[0]?.version ?? 0;
}

type Edit = {
  readonly startsAt?: Date;
  readonly fieldId?: string;
  readonly priceSen?: number;
  readonly playerLimit?: number;
  readonly cancelHours?: number;
  readonly repriceBooked?: boolean;
  readonly moveBookingIds?: readonly string[];
  readonly applyTo?: "this" | "series";
};

/** Calls api.update_game as the client, keeping what is not given; the raw result. */
export async function updateGame(
  db: PgClient,
  client: Client,
  gameId: string,
  edit: Edit,
) {
  const game = (
    await db.query("select * from public.games where id = $1", [gameId])
  ).rows[0];
  const local = localParts(edit.startsAt ?? game.starts_at, KL);
  return client.schema("api").rpc("update_game", {
    request_id: rid(),
    game_id: gameId,
    expected_version: game.version,
    field_id: edit.fieldId ?? game.field_id,
    local_date: local.date,
    local_start: local.time,
    duration_minutes: game.duration_minutes,
    players_per_side: game.players_per_side,
    formation: game.formation,
    player_limit: edit.playerLimit ?? game.player_limit,
    price_sen: edit.priceSen ?? game.price_sen,
    positions_matter: game.positions_matter,
    apply_to: edit.applyTo ?? "this",
    repeat_weekly: game.series_id !== null,
    keepers_open_hours: game.keepers_open_hours,
    name: game.name ?? undefined,
    payment_timing: game.payment_timing,
    hold_minutes: game.hold_minutes ?? undefined,
    cancel_hours: edit.cancelHours,
    reprice_booked: edit.repriceBooked ?? false,
    move_booking_ids:
      edit.moveBookingIds === undefined ? undefined : [...edit.moveBookingIds],
  });
}

/** Stops a started game at a price, as the client; the raw result. */
export async function stop(
  db: PgClient,
  client: Client,
  gameId: string,
  priceSen: number,
) {
  return client.schema("api").rpc("stop_game", {
    request_id: rid(),
    game_id: gameId,
    expected_version: await versionOf(db, gameId),
    price_sen: priceSen,
  });
}

/** Cancels a game as the client; the raw result. */
export function cancelGame(client: Client, gameId: string) {
  return client.schema("api").rpc("cancel_game", {
    request_id: rid(),
    game_id: gameId,
    stop_series: false,
  });
}
