import type { Client as PgClient } from "pg";
import { localParts } from "@/lib/game-time";
import type { Client } from "./accounts";
import { must, rid } from "./fixtures";

/**
 * Helpers for the spec 0009 database tests: reads of the notices a wrapper
 * made, control over a club's quiet hours (so no test depends on the time of
 * day it runs), and the sweep at a chosen time inside a transaction that is
 * always rolled back, because the sweep works on every club at once.
 */

const KL = "Asia/Kuala_Lumpur";

/** One notice as stored. */
export type StoredNotice = {
  readonly id: string;
  readonly person_id: string;
  readonly about_person_id: string | null;
  readonly kind: string;
  readonly game_id: string | null;
  readonly booking_id: string | null;
  readonly proof_id: string | null;
  readonly activity_id: string | null;
  readonly values: Record<string, unknown>;
  readonly dedupe_key: string;
  readonly urgent: boolean;
  readonly send_after: Date;
  readonly whatsapp_status: string;
  readonly whatsapp_sid: string | null;
  readonly failure_reason: string | null;
  readonly read_at: Date | null;
  readonly created_at: Date;
};

/** The club's notices, oldest first, of one kind when given. */
export async function noticesOf(
  db: PgClient,
  clubId: string,
  kind?: string,
): Promise<readonly StoredNotice[]> {
  const result = await db.query<StoredNotice>(
    `select * from public.notices
      where club_id = $1 and ($2::text is null or kind = $2)
      order by created_at, dedupe_key`,
    [clubId, kind ?? null],
  );
  return result.rows;
}

/** The one notice of a kind in the club; fails when there is not exactly one. */
export async function onlyNotice(
  db: PgClient,
  clubId: string,
  kind: string,
): Promise<StoredNotice> {
  const rows = await noticesOf(db, clubId, kind);
  const row = rows[0];
  if (row === undefined || rows.length !== 1) {
    throw new Error(`expected one ${kind} notice, found ${rows.length}`);
  }
  return row;
}

/** The send_notice jobs of a notice. */
export async function jobsOf(db: PgClient, noticeId: string) {
  const result = await db.query<{
    id: string;
    status: string;
    runner: string;
    tries: number;
    due_at: Date;
  }>(
    `select id, status, runner, tries, due_at from public.jobs
      where kind = 'send_notice' and record_id = $1 order by created_at`,
    [noticeId],
  );
  return result.rows;
}

/** Puts the club inside its quiet hours right now, or well outside them. */
export async function setQuietNow(
  db: PgClient,
  clubId: string,
  quiet: boolean,
): Promise<void> {
  const [from, to] = quiet ? [-1, 2] : [4, 5];
  await db.query(
    `update public.clubs
        set quiet_start = ((now() at time zone time_zone) + make_interval(hours => $2))::time,
            quiet_end   = ((now() at time zone time_zone) + make_interval(hours => $3))::time
      where id = $1`,
    [clubId, from, to],
  );
}

/** Runs the work in a transaction and always rolls it back. */
export async function rolledBack<T>(
  db: PgClient,
  work: () => Promise<T>,
): Promise<T> {
  await db.query("begin");
  try {
    return await work();
  } finally {
    await db.query("rollback");
  }
}

/**
 * Inside a rolled back transaction only: makes it 01:30 in every other club
 * at the given moment (default the hour now), so a sweep skips their chase
 * and purge and stays quick. It locks every club row until the rollback, so
 * never run it beside another test file.
 */
export async function hushOtherClubs(
  db: PgClient,
  clubId: string,
  at: Date = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000),
): Promise<void> {
  // A POSIX zone counts the hours behind UTC.
  const behind = at.getUTCHours() * 60 + at.getUTCMinutes() - 90;
  const size = Math.abs(behind);
  const zone = `X${behind < 0 ? "-" : "+"}${Math.floor(size / 60)}:${String(size % 60).padStart(2, "0")}`;
  await db.query("update public.clubs set time_zone = $2 where id <> $1", [
    clubId,
    zone,
  ]);
}

/**
 * Runs app.notice_sweep at a time given as club local date and time. Naming
 * the club hushes the others first (rolled back transactions only).
 */
export async function sweepAt(
  db: PgClient,
  local: string,
  onlyClubId?: string,
): Promise<void> {
  const at = new Date(`${local.replace(" ", "T")}:00+08:00`);
  if (onlyClubId !== undefined) {
    await hushOtherClubs(db, onlyClubId, at);
  }
  await db.query("select app.notice_sweep($1)", [at]);
}

/** Moves a game's kickoff straight in the database (to a whole second), as time passing would. */
export async function moveKickoff(
  db: PgClient,
  gameId: string,
  startsAt: Date,
): Promise<void> {
  await db.query("update public.games set starts_at = $2 where id = $1", [
    gameId,
    new Date(Math.floor(startsAt.getTime() / 1000) * 1000),
  ]);
}

type GameEdit = {
  readonly startsAt?: Date;
  readonly fieldId?: string;
  readonly priceSen?: number;
  readonly name?: string;
  readonly playerLimit?: number;
  /** Spec 0011 AC-18: a new price for everyone booked. On by default when the price is given. */
  readonly repriceBooked?: boolean;
  /** Spec 0011 AC-20: the bookings the fewer spots dialog named. */
  readonly moveBookingIds?: readonly string[];
};

/** Edits a game through api.update_game, keeping whatever is not given. */
export async function editGame(
  db: PgClient,
  client: Client,
  gameId: string,
  edit: GameEdit,
): Promise<string | null> {
  const game = (
    await db.query("select * from public.games where id = $1", [gameId])
  ).rows[0];
  const local = localParts(edit.startsAt ?? game.starts_at, KL);
  const saved = must(
    await client.schema("api").rpc("update_game", {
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
      apply_to: "this",
      repeat_weekly: false,
      keepers_open_hours: game.keepers_open_hours,
      name: edit.name ?? game.name ?? undefined,
      payment_timing: game.payment_timing,
      hold_minutes: game.hold_minutes ?? undefined,
      reprice_booked: edit.repriceBooked ?? edit.priceSen !== undefined,
      move_booking_ids:
        edit.moveBookingIds === undefined
          ? undefined
          : [...edit.moveBookingIds],
    }),
  ) as { activity_id: string | null };
  return saved.activity_id;
}

/** Marks one notice failed, as a send that failed for good would. */
export async function failNotice(
  db: PgClient,
  noticeId: string,
  reason = "unknown",
): Promise<void> {
  await db.query(
    "update public.notices set whatsapp_status = 'failed', failure_reason = $2 where id = $1",
    [noticeId, reason],
  );
}
