import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { Client as PgClient } from "pg";
import messages from "../messages/en.json" with { type: "json" };

// Shared by the spec 0010 browser tests: full games in the seed club, people
// who wait in them, and reads of what was saved. The three sizes run at the
// same time, so each test has its own game and its own people. The people are
// kept from run to run and their names sort last, so they never push the seed
// people off a list's first page. A game with activity rows can't be deleted,
// so games are left cancelled, and in the past: the games list shows cancelled
// games until their start, and hundreds of them make it too slow to test.

if (existsSync(".env.local")) {
  loadEnvFile(".env.local");
}

export const SEED_CLUB_ID = "00000000-0000-4000-8000-000000000014";
const SEED_FIELD_ID = "00000000-0000-4000-8000-0000000000f1";
const SEED_OWNER_ID = "00000000-0000-4000-8000-0000000000a1";
const PASSWORD = "test-password-0010";
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const SPOTS = 14;

/** Saves on a server shared by three browsers can take a while. */
export const AFTER_SAVE = { timeout: 30_000 };

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const system = createClient(url, process.env.SUPABASE_SECRET_KEY ?? "", {
  auth: { persistSession: false, autoRefreshToken: false },
});

export async function query<Row extends object>(
  sql: string,
  values: unknown[],
): Promise<Row[]> {
  const db = new PgClient({
    connectionString:
      process.env.SUPABASE_DB_URL ??
      "postgresql://postgres:postgres@127.0.0.1:54422/postgres",
  });
  await db.connect();
  try {
    return (await db.query<Row>(sql, values)).rows;
  } finally {
    await db.end();
  }
}

/** Fills a message's {placeholders}. */
export function fill(
  text: string,
  values: Record<string, string | number>,
): string {
  return Object.entries(values).reduce(
    (out, [key, value]) => out.replaceAll(`{${key}}`, String(value)),
    text,
  );
}

const openedGames: string[] = [];
const openedContexts: BrowserContext[] = [];

/** Call in afterEach: closes the browsers and leaves the games cancelled. */
export async function clearAll(): Promise<void> {
  await Promise.all(openedContexts.splice(0).map((one) => one.close()));
  for (const id of openedGames.splice(0)) {
    await query(
      `with offers as (
         update public.waitlist_offers set status = 'withdrawn', ended_at = now()
          where game_id = $1 and status = 'live'
       ), places as (
         update public.waitlist_entries set status = 'closed', ended_at = now()
          where game_id = $1 and status = 'waiting'
       )
       update public.games set status = 'cancelled', starts_at = now() - interval '3 days'
        where id = $1`,
      [id],
    );
  }
}

/** Fourteen people with no sign in who fill every test game's spots. */
const seatId = (slotNo: number): string =>
  `00000000-0000-4000-8000-0010000000${String(slotNo).padStart(2, "0")}`;

export type TestGame = { readonly id: string; readonly name: string };

/**
 * A 7 a side game three days out in the seed club, every spot booked except
 * the ones asked to stay free. Free of charge unless a price is given.
 */
export async function fullGame(
  options: {
    readonly priceSen?: number;
    readonly free?: readonly number[];
  } = {},
): Promise<TestGame> {
  const name = `Waitlist test ${crypto.randomUUID().slice(0, 8)}`;
  const seats = Array.from({ length: SPOTS }, (_, index) => index + 1);
  await query(
    `with made as (
       insert into public.people (id, full_name)
       select id, 'Zz Seat ' || slot_no
         from unnest($1::uuid[], $2::int[]) as seat (id, slot_no)
       on conflict do nothing
     )
     select 1`,
    [seats.map(seatId), seats],
  );
  await query(
    `insert into public.club_members (club_id, person_id, member_kind, display_name)
     select $1, id, 'walk_up', 'Zz Seat ' || slot_no
       from unnest($2::uuid[], $3::int[]) as seat (id, slot_no)
     on conflict do nothing`,
    [SEED_CLUB_ID, seats.map(seatId), seats],
  );
  const [game] = await query<{ id: string }>(
    `insert into public.games (club_id, field_id, name, starts_at, players_per_side, formation,
                               price_sen, player_limit, positions_matter, keepers_open_hours)
     values ($1, $2, $3, date_trunc('hour', now()) + interval '3 days', 7, '2-3-1', $4, $5, false, 0)
     returning id`,
    [SEED_CLUB_ID, SEED_FIELD_ID, name, options.priceSen ?? 0, SPOTS],
  );
  const id = game?.id ?? "";
  openedGames.push(id);
  await query(
    `insert into public.spots (club_id, game_id, slot_no, role)
     select $1, $2, n, 'any' from generate_series(1, $3::int) n`,
    [SEED_CLUB_ID, id, SPOTS],
  );
  const taken = seats.filter((slotNo) => !options.free?.includes(slotNo));
  await query(
    `insert into public.bookings (club_id, game_id, spot_id, person_id)
     select $1, $2, s.id, seat.id
       from unnest($3::uuid[], $4::int[]) as seat (id, slot_no)
       join public.spots s on s.game_id = $2 and s.slot_no = seat.slot_no`,
    [SEED_CLUB_ID, id, taken.map(seatId), taken],
  );
  return { id, name };
}

/** The owner takes whoever holds this spot out of the game. */
export async function freeSpot(game: TestGame, slotNo: number): Promise<void> {
  const rows = await query(
    `select app.admin_remove_booking(row('person', $3::uuid)::app.actor, gen_random_uuid(), b.id)
       from public.bookings b join public.spots s on s.id = b.spot_id
      where b.game_id = $1 and s.slot_no = $2 and b.status = 'active'`,
    [game.id, slotNo, SEED_OWNER_ID],
  );
  expect(rows).toHaveLength(1);
}

export type Player = {
  readonly personId: string;
  readonly name: string;
  readonly phone: string;
  readonly page: Page;
  /** Joins the waitlist without the screen, as another phone would. */
  readonly join: (game: TestGame) => Promise<void>;
};

const SIZES = ["phone", "tablet", "laptop"];
/**
 * Each test names its own people here. Only add at the end: the place is
 * their number. A name used in notices.spec.ts is taken in the seed club.
 */
const PEOPLE = [
  "join",
  "drag",
  "keys",
  "taker",
  "watcher",
  "tapper",
  "dropper",
  "passer",
  "passNext",
  "visitor",
  "late",
  "oldDebt",
  "blocked",
  "first",
  "second",
  "third",
  "removed",
  "holder",
  "bookedIn",
  "gamesHelper",
  "ahead",
  "offerer",
  "offerFriend",
  "cashHelper",
  "refundee",
  "noPowers",
  "offerFresh",
  "moneyTarget",
  "cantCome",
  "leaver",
  "lateLeaver",
  "recordMe",
] as const;

async function addMember(phone: string, name: string): Promise<string> {
  const user = await system.auth.admin.createUser({
    phone: phone.slice(1),
    phone_confirm: true,
    password: PASSWORD,
  });
  expect(user.error).toBeNull();
  const [person] = await query<{ id: string }>(
    "insert into public.people (full_name, phone, auth_user_id) values ($1, $2, $3) returning id",
    [name, phone, user.data.user?.id],
  );
  await query(
    `insert into public.club_members (club_id, person_id, member_kind, status, display_name)
     values ($1, $2, 'account', 'active', $3)`,
    [SEED_CLUB_ID, person?.id, name],
  );
  return person?.id ?? "";
}

/** A member of the seed club, signed in, in a browser of their own. */
export async function player(
  browser: Browser,
  baseURL: string | undefined,
  key: (typeof PEOPLE)[number],
): Promise<Player> {
  const size = test.info().project.name;
  // Repeats (--repeat-each, up to 10) run side by side, so each has its own.
  const repeat = test.info().repeatEachIndex;
  const place = String(PEOPLE.indexOf(key)).padStart(3, "0");
  const phone = `+601971${repeat}${SIZES.indexOf(size)}${place}`;
  const name = `Zz ${size} ${key}${repeat === 0 ? "" : ` ${repeat}`}`;
  const [known] = await query<{ id: string }>(
    "select id from public.people where phone = $1",
    [phone],
  );
  const personId = known?.id ?? (await addMember(phone, name));

  // The app's own cookie client writes the session, so the cookies are the
  // ones the server reads.
  const jar = new Map<string, string>();
  const client = createServerClient(
    url,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "",
    {
      cookies: {
        getAll: () => [...jar].map(([key, value]) => ({ name: key, value })),
        setAll: (all) => all.forEach((one) => jar.set(one.name, one.value)),
      },
    },
  );
  const signedIn = await client.auth.signInWithPassword({
    phone,
    password: PASSWORD,
    options: { captchaToken: "XXXX.DUMMY.TOKEN.XXXX" },
  });
  expect(signedIn.error).toBeNull();
  const context = await browser.newContext({
    baseURL,
    ...test.info().project.use,
    storageState: undefined,
  });
  openedContexts.push(context);
  await context.addCookies(
    [...jar].map(([cookie, value]) => ({
      name: cookie,
      value,
      url: baseURL ?? "http://localhost:3000",
    })),
  );
  return {
    personId,
    name,
    phone,
    page: await context.newPage(),
    join: async (game) => {
      const { error } = await client.schema("api").rpc("join_waitlist", {
        request_id: crypto.randomUUID(),
        game_id: game.id,
      });
      expect(error).toBeNull();
    },
  };
}

/** Everyone waiting in a game, by name, in the saved order. */
export async function savedQueue(game: TestGame): Promise<readonly string[]> {
  const rows = await query<{ full_name: string }>(
    `select p.full_name from app.waitlist_ranks($1) r
       join public.people p on p.id = r.person_id order by r.rank`,
    [game.id],
  );
  return rows.map((row) => row.full_name);
}

/** How each of a person's places in a game stands, oldest first. */
export async function placesOf(
  game: TestGame,
  personId: string,
): Promise<readonly string[]> {
  const rows = await query<{ status: string }>(
    `select status from public.waitlist_entries
      where game_id = $1 and person_id = $2 order by created_at, id`,
    [game.id, personId],
  );
  return rows.map((row) => row.status);
}

/** The slot a person plays on, or undefined. */
export async function slotOf(
  game: TestGame,
  personId: string,
): Promise<number | undefined> {
  const [row] = await query<{ slot_no: number }>(
    `select s.slot_no from public.bookings b join public.spots s on s.id = b.spot_id
      where b.game_id = $1 and b.person_id = $2 and b.status = 'active'`,
    [game.id, personId],
  );
  return row?.slot_no;
}

/**
 * Opens a game page and waits for the live dot, which shows only once the
 * page script runs and the realtime channel joins, so taps reach React.
 */
export async function openLive(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.getByText(messages.game.live, { exact: true })).toBeVisible(
    { timeout: 15_000 },
  );
}

/** Nothing scrolls sideways and the accessibility scan finds nothing (AC-28). */
export async function expectSound(page: Page): Promise<void> {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  const { violations } = await new AxeBuilder({ page })
    .withTags(WCAG_TAGS)
    .analyze();
  expect(violations.map((one) => `${one.id}: ${one.help}`)).toEqual([]);
}
