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
import { OWNER_STATE } from "./global-setup";

// Spec 0009, notices in the app, at the three sizes of playwright.config.ts.
// The three sizes run at the same time, so each test has its own member of
// the seed club and signs them in by password (as tests/db/accounts.ts
// does): nobody else's notices move their bell. Games with activity rows
// can't be deleted, so they are left cancelled. Nothing is really sent:
// NOTIFY_MODE is log.

if (existsSync(".env.local")) {
  loadEnvFile(".env.local");
}

const SEED_CLUB_ID = "00000000-0000-4000-8000-000000000014";
const SEED_FIELD_ID = "00000000-0000-4000-8000-0000000000f1";
const PASSWORD = "test-password-0009";
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const { errors, notices, messagesAdmin, support } = messages;

/** Saves on a server shared by three browsers can take a while. */
const AFTER_SAVE = { timeout: 30_000 };

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const system = createClient(url, process.env.SUPABASE_SECRET_KEY ?? "", {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function query<Row extends object>(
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

/** Makes the person, their sign in and their membership. */
async function addMember(
  phone: string,
  name: string,
  role: "player" | "helper",
): Promise<string> {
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
    `insert into public.club_members (club_id, person_id, role, member_kind, status, display_name)
     values ($1, $2, $3, 'account', 'active', $4)`,
    [SEED_CLUB_ID, person?.id, role, name],
  );
  return person?.id ?? "";
}

/** Each size and test has its own people, kept from run to run. */
const SIZES = ["phone", "tablet", "laptop"];
const PEOPLE = [
  "bell",
  "pages",
  "switches",
  "failed",
  "unpaid",
  "player",
  "helper",
  "early",
  "offline",
  "owing",
  "paging",
  "keysPlayer",
  "keysOwner",
  "keysRemind",
  "waking",
  "held",
];

/**
 * A member of the seed club, signed in, in a browser of their own. The same
 * people are used again on every run (a member with history can't be
 * deleted), and start each test with no notices and both switches on. Their
 * names sort last, so they never push the seed people off a list's first page.
 */
async function newMember(
  browser: Browser,
  baseURL: string | undefined,
  key: string,
  role: "player" | "helper" = "player",
) {
  const size = test.info().project.name;
  // Repeats (--repeat-each, up to 10) run side by side, so each has its own.
  const repeat = test.info().repeatEachIndex;
  const phone = `+601970${repeat}${SIZES.indexOf(size)}00${PEOPLE.indexOf(key)}`;
  const name = `Zz ${size} ${key}${repeat === 0 ? "" : ` ${repeat}`}`;
  const [known] = await query<{ id: string }>(
    "select id from public.people where phone = $1",
    [phone],
  );
  const personId = known?.id ?? (await addMember(phone, name, role));
  await query("delete from public.notices where person_id = $1", [personId]);
  await query(
    `update public.club_members set remind_games = true, notify_next_game = true
      where club_id = $1 and person_id = $2`,
    [SEED_CLUB_ID, personId],
  );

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
  });
  await context.addCookies(
    [...jar].map(([key, value]) => ({
      name: key,
      value,
      url: baseURL ?? "http://localhost:3000",
    })),
  );
  return { personId, name, client, context };
}

/** A paid 7 a side game in the seed club, three days out. */
async function makeGame(): Promise<string> {
  const [game] = await query<{ id: string }>(
    `insert into public.games (club_id, field_id, name, starts_at, players_per_side, formation,
                               price_sen, player_limit, positions_matter, keepers_open_hours)
     values ($1, $2, $3, date_trunc('hour', now()) + interval '3 days', 7, '2-3-1', 1500, 14, false, 0)
     returning id`,
    [
      SEED_CLUB_ID,
      SEED_FIELD_ID,
      `Notice test ${crypto.randomUUID().slice(0, 8)}`,
    ],
  );
  await query(
    `insert into public.spots (club_id, game_id, slot_no, role)
     select $1, $2, n, 'any' from generate_series(1, 14) n`,
    [SEED_CLUB_ID, game?.id],
  );
  return game?.id ?? "";
}

type Member = Awaited<ReturnType<typeof newMember>>;

async function book(member: Member, gameId: string): Promise<void> {
  const { error } = await member.client.schema("api").rpc("book_spot", {
    request_id: crypto.randomUUID(),
    game_id: gameId,
    slot_no: 3,
  });
  expect(error).toBeNull();
}

/** Stores one game_cancelled notice for the member, sent or failed. */
async function storeNotice(
  member: Member,
  change: { readonly failure?: string; readonly minutesAgo?: number } = {},
): Promise<void> {
  await query(
    `insert into public.notices (club_id, person_id, kind, values, dedupe_key, send_after,
                                 whatsapp_status, failure_reason, status_at, created_at)
     select $1, $2, 'game_cancelled',
            jsonb_build_object('starts_at', now(), 'field_name', 'Seed Field'),
            'e2e:' || gen_random_uuid()::text, t.at,
            case when $3::text is null then 'sent' else 'failed' end, $3::text, t.at, t.at
       from (select now() - make_interval(mins => $4) as at) t`,
    [
      SEED_CLUB_ID,
      member.personId,
      change.failure ?? null,
      change.minutesAgo ?? 0,
    ],
  );
}

/** Stores a waiting notice held until 8:00 AM club time tomorrow, on top of every list. */
async function storeHeldNotice(member: Member): Promise<void> {
  await query(
    `insert into public.notices (club_id, person_id, kind, values, dedupe_key, send_after,
                                 whatsapp_status, created_at)
     select c.id, $2, 'game_cancelled',
            jsonb_build_object('starts_at', now(), 'field_name', 'Seed Field'),
            'e2e:' || gen_random_uuid()::text,
            ((now() at time zone c.time_zone)::date + 1 + time '08:00') at time zone c.time_zone,
            'waiting', now() + interval '5 minutes'
       from public.clubs c where c.id = $1`,
    [SEED_CLUB_ID, member.personId],
  );
}

function bell(page: Page, unread: number) {
  const name = unread === 0 ? "Notices" : `Notices, ${String(unread)} unread`;
  return page.getByRole("link", { name, exact: true });
}

async function expectAccessible(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(WCAG_TAGS)
    .analyze();
  expect(violations.map((one) => `${one.id}: ${one.help}`)).toEqual([]);
}

async function expectNoSideScroll(page: Page): Promise<void> {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
}

/** Drops every save from the page, as a lost connection does. */
async function dropSaves(page: Page): Promise<() => Promise<void>> {
  await page.route("**/*", (route) =>
    route.request().method() === "POST" &&
    route.request().headers()["next-action"] !== undefined
      ? route.abort("connectionfailed")
      : route.fallback(),
  );
  return () => page.unroute("**/*");
}

const opened: BrowserContext[] = [];
const games: string[] = [];

async function member(
  browser: Browser,
  baseURL: string | undefined,
  key: string,
  role?: "player" | "helper",
): Promise<Member> {
  const made = await newMember(browser, baseURL, key, role);
  opened.push(made.context);
  return made;
}

test.afterEach(async () => {
  await Promise.all(opened.splice(0).map((context) => context.close()));
  for (const id of games.splice(0)) {
    await query("update public.games set status = 'cancelled' where id = $1", [
      id,
    ]);
  }
});

test.describe("the player's notices (AC-16, AC-17)", () => {
  test("a booking rings the bell live, and reading it clears the count", async ({
    browser,
    baseURL,
  }) => {
    const player = await member(browser, baseURL, "bell");
    const gameId = await makeGame();
    games.push(gameId);
    const page = await player.context.newPage();
    await page.goto("/");
    await expect(bell(page, 0)).toBeVisible();
    await page.waitForLoadState("networkidle");

    await book(player, gameId);
    await expect(bell(page, 1)).toBeVisible({ timeout: 15_000 });

    await bell(page, 1).click();
    await page.waitForURL("**/notices");
    const row = page.getByRole("main").getByRole("listitem").filter({
      hasText: "You are booked on spot 3",
    });
    await expect(row).toContainText("RM 15.00 to pay.");
    await expect(row.getByText(notices.unread, { exact: true })).toBeVisible();
    await expect(bell(page, 0)).toBeVisible(AFTER_SAVE);

    await row.getByRole("link").click();
    await page.waitForURL("**/pay?booking=*");
  });

  test("a notice sent before the bell is listening still rings it", async ({
    browser,
    baseURL,
  }) => {
    const player = await member(browser, baseURL, "early");
    const page = await player.context.newPage();
    const joins: string[] = [];
    page.on("websocket", (socket) =>
      socket.on("framesent", ({ payload }) => {
        const frame = String(payload);
        if (frame.includes("phx_join") && frame.includes("person:")) {
          joins.push(frame);
        }
      }),
    );
    // Hold the live socket shut until the notice and its signal are gone.
    const gate = Promise.withResolvers<undefined>();
    await page.routeWebSocket(/\/realtime\//, async (socket) => {
      await gate.promise;
      socket.connectToServer();
    });
    await page.goto("/");
    await expect(bell(page, 0)).toBeVisible();

    await storeNotice(player);
    await query("select app.signal_person($1)", [player.personId]);
    gate.resolve(undefined);

    await expect(bell(page, 1)).toBeVisible({ timeout: 15_000 });
    // A join without the session token is refused, and the bell stays deaf
    // until a retry many seconds later.
    expect(joins.length).toBeGreaterThan(0);
    expect(joins.filter((join) => !join.includes("access_token"))).toEqual([]);
  });

  test("a signal lost while the live server wakes up still rings the bell", async ({
    browser,
    baseURL,
  }) => {
    const player = await member(browser, baseURL, "waking");
    const page = await player.context.newPage();
    // After a quiet spell the live server accepts a join seconds before it
    // can pass messages on, and says so when it can. Hold that word back and
    // drop the signals sent before it.
    const joined = Promise.withResolvers<undefined>();
    const awake = Promise.withResolvers<undefined>();
    await page.routeWebSocket(/\/realtime\//, (socket) => {
      const server = socket.connectToServer();
      server.onMessage(async (message) => {
        const text = String(message);
        if (text.includes("changed")) {
          return;
        }
        if (text.includes("Replication connection established")) {
          await awake.promise;
        }
        socket.send(message);
        if (text.includes("person:") && text.includes("phx_reply")) {
          joined.resolve(undefined);
        }
      });
    });
    const refreshed = page.waitForResponse(
      (response) =>
        /\/\?_rsc=/.test(response.url()) &&
        response.request().headers()["next-router-prefetch"] === undefined,
    );
    await page.goto("/");
    await joined.promise;
    // Let the refresh that follows every join finish with nothing to show.
    await refreshed;
    await page.waitForLoadState("networkidle");
    await expect(bell(page, 0)).toBeVisible();

    await storeNotice(player);
    awake.resolve(undefined);

    await expect(bell(page, 1)).toBeVisible({ timeout: 15_000 });
  });

  test("the list pages by 30 and fits the screen", async ({
    browser,
    baseURL,
  }) => {
    const player = await member(browser, baseURL, "pages");
    for (const minutesAgo of Array.from({ length: 32 }, (_, i) => i)) {
      await storeNotice(player, { minutesAgo });
    }
    const page = await player.context.newPage();
    await page.goto("/notices");
    const rows = page.getByRole("link", { name: /is cancelled/ });

    await expect(rows).toHaveCount(30);
    // Opening the page read those 30; the two older ones still count.
    await expect(bell(page, 2)).toBeVisible(AFTER_SAVE);
    await expectNoSideScroll(page);
    await expectAccessible(page);

    await page.getByRole("button", { name: notices.showMore }).click();
    await expect(rows).toHaveCount(32);
    await expect(
      page.getByRole("button", { name: notices.showMore }),
    ).toBeHidden();
  });

  test("the switches save by keyboard and stay after a reload", async ({
    browser,
    baseURL,
  }) => {
    const player = await member(browser, baseURL, "switches");
    const page = await player.context.newPage();
    await page.goto("/notices");
    await page.waitForLoadState("networkidle");
    await expect(page.getByText(notices.empty)).toBeVisible();
    const games = page.getByRole("switch", {
      name: notices.switches.remindGames,
    });
    await expect(games).toBeChecked();

    await games.focus();
    await page.keyboard.press("Space");
    await expect(page.getByText(notices.switches.saved)).toBeAttached(
      AFTER_SAVE,
    );
    await page.reload();

    await expect(games).not.toBeChecked();
    await expect(
      page.getByRole("switch", { name: notices.switches.nextGame }),
    ).toBeChecked();
  });

  test("a lost connection puts a switch back and keeps the list (AC-17)", async ({
    browser,
    baseURL,
  }) => {
    const player = await member(browser, baseURL, "offline");
    for (const minutesAgo of Array.from({ length: 32 }, (_, i) => i)) {
      await storeNotice(player, { minutesAgo });
    }
    const page = await player.context.newPage();
    await page.goto("/notices");
    await page.waitForLoadState("networkidle");
    const games = page.getByRole("switch", {
      name: notices.switches.remindGames,
    });
    const rows = page.getByRole("link", { name: /is cancelled/ });
    const more = page.getByRole("button", { name: notices.showMore });
    const restore = await dropSaves(page);

    await games.click();
    await expect(page.getByText(errors.general)).toBeVisible();
    await expect(games).toBeChecked();
    await expect(games).toBeEnabled();
    await more.click();
    await expect(page.getByText(notices.loadFailed)).toBeVisible();
    await expect(rows).toHaveCount(30);

    await restore();
    await more.click();
    await expect(rows).toHaveCount(32);
    await expect(page.getByText(notices.loadFailed)).toBeHidden();
    await games.click();
    await expect(page.getByText(notices.switches.saved)).toBeAttached(
      AFTER_SAVE,
    );
    await expect(games).not.toBeChecked();
  });

  test("the keyboard keeps its place on the switches and Show more (AC-27)", async ({
    browser,
    baseURL,
  }) => {
    const player = await member(browser, baseURL, "keysPlayer");
    for (const minutesAgo of Array.from({ length: 32 }, (_, i) => i)) {
      await storeNotice(player, { minutesAgo });
    }
    const page = await player.context.newPage();
    await page.goto("/notices");
    await page.waitForLoadState("networkidle");
    const nextGame = page.getByRole("switch", {
      name: notices.switches.nextGame,
    });
    const rows = page.getByRole("link", { name: /is cancelled/ });

    await nextGame.focus();
    await page.keyboard.press("Space");
    await expect(page.getByText(notices.switches.saved)).toBeAttached(
      AFTER_SAVE,
    );
    await expect(nextGame).toBeFocused();

    await page.getByRole("button", { name: notices.showMore }).focus();
    await page.keyboard.press("Enter");
    await expect(rows).toHaveCount(32);
    // The button is gone, so the first new row takes its place.
    await expect(rows.nth(30)).toBeFocused();
  });

  test("a visitor is sent to sign in and back", async ({ page }) => {
    await page.goto("/notices");
    await page.waitForURL("**/sign-in?next=%2Fnotices");
    await page.goto("/");
    await expect(page.getByRole("link", { name: /^Notices/ })).toHaveCount(0);
  });
});

test.describe("the owner's side", () => {
  test.use({ storageState: OWNER_STATE });

  test("a message held for quiet hours says until when (AC-14, AC-21)", async ({
    page,
    browser,
    baseURL,
  }) => {
    const player = await member(browser, baseURL, "held");
    await storeHeldNotice(player);

    // The player sees it at once, with the time WhatsApp follows.
    const own = await player.context.newPage();
    await own.goto("/notices");
    await expect(own.getByRole("link", { name: /is cancelled/ })).toContainText(
      "WhatsApp at 8:00 AM",
    );

    await page.goto("/admin/messages?show=all");
    const row = page
      .getByRole("main")
      .getByRole("listitem")
      .filter({ hasText: player.name });
    await expect(row).toContainText("Held until 8:00 AM");
    await expect(row.getByRole("button")).toHaveCount(0);
  });

  test("a failed message shows why, and Retry sends it again (AC-21)", async ({
    page,
    browser,
    baseURL,
  }) => {
    const player = await member(browser, baseURL, "failed");
    await storeNotice(player, { failure: "not_on_whatsapp" });
    await page.goto("/admin/messages");
    await page.waitForLoadState("networkidle");
    const row = page
      .getByRole("main")
      .getByRole("listitem")
      .filter({ hasText: player.name });

    await expect(row).toContainText(messagesAdmin.reason.not_on_whatsapp);
    await expect(
      page.getByRole("link", { name: /^Messages\s*, \d+ failed$/ }).first(),
    ).toBeAttached();
    await expectNoSideScroll(page);
    await expectAccessible(page);

    await row
      .getByRole("button", { name: `Retry the message to ${player.name}` })
      .click();
    await expect(page.getByText(messagesAdmin.retried)).toBeVisible(AFTER_SAVE);
    await expect(row.getByRole("button")).toHaveCount(0);

    await page
      .getByRole("button", { name: messagesAdmin.all, exact: true })
      .click();
    await page.waitForURL("**/admin/messages?show=all");
    await expect(row).toBeVisible();
    await expect(row).not.toContainText(messagesAdmin.reason.not_on_whatsapp);
  });

  test("Remind unpaid works once and says so (AC-12)", async ({
    page,
    browser,
    baseURL,
  }) => {
    const player = await member(browser, baseURL, "unpaid");
    const gameId = await makeGame();
    games.push(gameId);
    await book(player, gameId);
    await page.goto(`/admin/games/${gameId}`);
    await page.waitForLoadState("networkidle");
    const remind = page.getByRole("button", { name: notices.remind.button });

    await remind.click();

    await expect(page.getByText(/^Reminded 1 player.*tomorrow\.$/)).toBeVisible(
      AFTER_SAVE,
    );
    await expect(remind).toBeDisabled();
    const sent = await query(
      "select 1 from public.notices where person_id = $1 and kind = 'unpaid_reminder'",
      [player.personId],
    );
    expect(sent).toHaveLength(1);
  });

  test("Remind unpaid can be tried again after a lost connection", async ({
    page,
    browser,
    baseURL,
  }) => {
    const player = await member(browser, baseURL, "owing");
    const gameId = await makeGame();
    games.push(gameId);
    await book(player, gameId);
    await page.goto(`/admin/games/${gameId}`);
    await page.waitForLoadState("networkidle");
    const remind = page.getByRole("button", { name: notices.remind.button });
    const restore = await dropSaves(page);

    await remind.click();
    await expect(page.getByText(errors.general)).toBeVisible();
    await expect(remind).toBeEnabled();
    await restore();
    await remind.click();
    await expect(page.getByText(/^Reminded 1 player.*tomorrow\.$/)).toBeVisible(
      AFTER_SAVE,
    );
  });

  test("the keyboard keeps its place on Messages (AC-27)", async ({
    page,
    browser,
    baseURL,
  }) => {
    const player = await member(browser, baseURL, "keysOwner");
    await storeNotice(player, { failure: "not_on_whatsapp" });
    await page.goto("/admin/messages");
    await page.waitForLoadState("networkidle");
    const chip = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const row = page
      .getByRole("main")
      .getByRole("listitem")
      .filter({ hasText: player.name });

    await chip(messagesAdmin.failed).focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await page.waitForURL("**/admin/messages?show=all");
    await expect(chip(messagesAdmin.all)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(chip(messagesAdmin.all)).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Enter");
    await page.waitForURL("**/admin/messages");
    await expect(chip(messagesAdmin.failed)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(chip(messagesAdmin.failed)).toBeFocused();

    await row
      .getByRole("button", { name: `Retry the message to ${player.name}` })
      .focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText(messagesAdmin.retried)).toBeVisible(AFTER_SAVE);
    await expect(row).toBeFocused();
  });

  test("Remind unpaid keeps the keyboard's place (AC-27)", async ({
    page,
    browser,
    baseURL,
  }) => {
    const player = await member(browser, baseURL, "keysRemind");
    const gameId = await makeGame();
    games.push(gameId);
    await book(player, gameId);
    await page.goto(`/admin/games/${gameId}`);
    await page.waitForLoadState("networkidle");
    const remind = page.getByRole("button", { name: notices.remind.button });

    await remind.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText(/^Reminded 1 player.*tomorrow\.$/)).toBeVisible(
      AFTER_SAVE,
    );
    await expect(remind).toBeDisabled();
    await expect(remind).toBeFocused();
  });

  test("the notice settings can be saved again after a lost connection", async ({
    page,
  }) => {
    await page.goto("/admin/settings/payments");
    await page.waitForLoadState("networkidle");
    const form = page.getByRole("form", { name: notices.settings.title });
    const save = form.getByRole("button", { name: notices.settings.save });
    const restore = await dropSaves(page);
    await save.click();
    await expect(form.getByRole("alert")).toHaveText(errors.general);
    await restore();
    await save.click();
    await expect(page.getByText(notices.settings.saved)).toBeVisible(
      AFTER_SAVE,
    );
    await expect(form.getByRole("alert")).toHaveCount(0);
  });

  test("Messages stays open when Show more loses the connection, then loads more", async ({
    page,
    browser,
    baseURL,
  }) => {
    const player = await member(browser, baseURL, "paging");
    for (const minutesAgo of Array.from({ length: 32 }, (_, i) => i)) {
      await storeNotice(player, { minutesAgo });
    }
    await page.goto("/admin/messages?show=all");
    await page.waitForLoadState("networkidle");
    const rows = page.getByRole("main").getByRole("listitem");
    await expect(rows).toHaveCount(30);
    const restore = await dropSaves(page);
    await page.getByRole("button", { name: messagesAdmin.showMore }).click();
    await expect(page.getByText(messagesAdmin.loadFailed)).toBeVisible();
    await expect(
      page.getByRole("heading", { name: support.error.title }),
    ).toHaveCount(0);
    await expect(rows).toHaveCount(30);

    // Back online, the same button loads the next page (AC-21).
    await restore();
    await page.getByRole("button", { name: messagesAdmin.showMore }).click();
    await expect.poll(() => rows.count(), AFTER_SAVE).toBeGreaterThan(30);
    await expect(page.getByText(messagesAdmin.loadFailed)).toBeHidden();
  });

  test("the notice settings refuse bad values and save good ones (AC-23)", async ({
    page,
  }) => {
    await page.goto("/admin/settings/payments");
    await page.waitForLoadState("networkidle");
    const form = page.getByRole("form", { name: notices.settings.title });
    const hours = form.getByLabel(notices.settings.reminderHours);
    const save = form.getByRole("button", { name: notices.settings.save });
    // The three sizes share the seed club, so what is saved is what it had.
    const before = await hours.inputValue();

    await hours.fill("73");
    await save.click();
    await expect(form.getByRole("alert")).toHaveText(notices.settings.invalid);

    await hours.fill(before);
    await save.click();
    await expect(page.getByText(notices.settings.saved)).toBeVisible(
      AFTER_SAVE,
    );
    await expect(form.getByRole("alert")).toHaveCount(0);
    await expectNoSideScroll(page);
    await expectAccessible(page);
  });
});

test("a player and a helper without powers get no messages (AC-21)", async ({
  browser,
  baseURL,
}) => {
  for (const role of ["player", "helper"] as const) {
    const person = await member(browser, baseURL, role, role);
    const page = await person.context.newPage();
    await page.goto("/admin/messages");
    await expect(
      page.getByRole("heading", { name: support.noAccess.title }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: messagesAdmin.title }),
    ).toHaveCount(0);
  }
});
