import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { Client as PgClient } from "pg";
import messages from "../messages/en.json" with { type: "json" };
import { OWNER_STATE, PLAYER_STATE } from "./global-setup";

// Spec 0007, the activity record and undo, at the three sizes of
// playwright.config.ts. Each test makes its own free game in the seed club
// and books the seed player on it straight in the database. The owner then
// removes them through the app, which records the change. A game with
// activity rows can't be deleted (the record is add only), so it is left
// cancelled after the test.

if (existsSync(".env.local")) {
  loadEnvFile(".env.local");
}

const SEED_CLUB_ID = "00000000-0000-4000-8000-000000000014";
const SEED_FIELD_ID = "00000000-0000-4000-8000-0000000000f1";
const SEED_OWNER_ID = "00000000-0000-4000-8000-0000000000a1";
const SEED_PLAYER_ID = "00000000-0000-4000-8000-0000000000a2";
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const { activity, ownerGame, support } = messages;

/** Saves on the dev server shared by three browsers can take a while. */
const AFTER_SAVE = { timeout: 30_000 };

const REMOVED = fill(activity.sentence.booking_ended.removed, {
  name: "Player",
  slot: 3,
});

function systemClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
    process.env.SUPABASE_SECRET_KEY ?? "",
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}

/** Runs one query on a direct database connection. */
async function query(sql: string, values: unknown[]): Promise<void> {
  const db = new PgClient({
    connectionString:
      process.env.SUPABASE_DB_URL ??
      "postgresql://postgres:postgres@127.0.0.1:54422/postgres",
  });
  await db.connect();
  try {
    await db.query(sql, values);
  } finally {
    await db.end();
  }
}

/** Fills a message's {placeholders}. */
function fill(text: string, values: Record<string, string | number>): string {
  return Object.entries(values).reduce(
    (out, [key, value]) => out.replace(`{${key}}`, String(value)),
    text,
  );
}

/** A free 7 a side game, any spot, three days out. */
async function makeGame(): Promise<string> {
  const system = systemClient();
  const { data: row, error } = await system
    .from("games")
    .insert({
      club_id: SEED_CLUB_ID,
      field_id: SEED_FIELD_ID,
      name: `Activity test ${crypto.randomUUID().slice(0, 8)}`,
      starts_at: new Date(Date.now() + 3 * 86_400_000).toISOString(),
      players_per_side: 7,
      formation: "2-3-1",
      price_sen: 0,
      player_limit: 14,
      positions_matter: false,
      keepers_open_hours: 0,
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  const gameId = (row as { id: string }).id;
  const spots = await system.from("spots").insert(
    Array.from({ length: 14 }, (_, index) => ({
      club_id: SEED_CLUB_ID,
      game_id: gameId,
      slot_no: index + 1,
      role: "any",
    })),
  );
  expect(spots.error).toBeNull();
  return gameId;
}

/** Books a seed person straight in the database, as another browser would. */
async function bookDirect(
  gameId: string,
  slotNo: number,
  personId: string,
): Promise<void> {
  const system = systemClient();
  const { data } = await system
    .from("spots")
    .select("id")
    .eq("game_id", gameId)
    .eq("slot_no", slotNo)
    .single();
  const { error } = await system.from("bookings").insert({
    club_id: SEED_CLUB_ID,
    game_id: gameId,
    spot_id: (data as { id: string }).id,
    person_id: personId,
  });
  expect(error).toBeNull();
}

/** The slot the seed player holds in a game, if any. */
async function playerSlot(gameId: string): Promise<number | undefined> {
  const { data } = await systemClient()
    .from("bookings")
    .select("spots (slot_no)")
    .eq("game_id", gameId)
    .eq("person_id", SEED_PLAYER_ID)
    .eq("status", "active");
  const rows = (data ?? []) as unknown as { spots: { slot_no: number } }[];
  return rows[0]?.spots.slot_no;
}

/** Leaves the game cancelled: its activity rows keep it, so it can't go. */
async function retireGame(gameId: string): Promise<void> {
  const { error } = await systemClient()
    .from("games")
    .update({ status: "cancelled" })
    .eq("id", gameId);
  expect(error).toBeNull();
}

/**
 * Opens the owner game page and waits for the live dot, which shows only
 * once the page script runs, so taps reach React.
 */
async function openGame(page: Page, gameId: string): Promise<void> {
  await page.goto(`/admin/games/${gameId}`);
  await page.waitForLoadState("networkidle");
  await expect(page.getByText(messages.game.live, { exact: true })).toBeVisible(
    { timeout: 15_000 },
  );
  // The live channel may refresh the page once it joins; let that land.
  await page.waitForLoadState("networkidle");
}

/** The Activity section under the pitch. */
function activitySection(page: Page) {
  return page.getByRole("region", { name: activity.title });
}

/** The confirm: a bottom drawer below 768 pixels, an alert dialog from 768. */
function confirmBox(page: Page, name: string) {
  return page
    .getByRole("alertdialog", { name })
    .or(page.getByRole("dialog", { name }));
}

/** Confirms the removal of the seed player, without waiting for the refresh. */
async function confirmRemoval(page: Page) {
  await page
    .getByRole("button", {
      name: fill(ownerGame.list.removeLabel, { name: "Player" }),
    })
    .click();
  const confirm = confirmBox(
    page,
    fill(ownerGame.remove.title, { name: "Player" }),
  );
  await confirm
    .getByRole("button", { name: ownerGame.remove.confirm, exact: true })
    .click();
  return confirm;
}

/** Removes the seed player through the owner game view. */
async function removePlayer(page: Page): Promise<void> {
  const confirm = await confirmRemoval(page);
  await expect(confirm).toBeHidden(AFTER_SAVE);
}

/** The record's Undo button on the removal row. */
function undoRemoval(page: Page) {
  return activitySection(page).getByRole("button", {
    name: fill(activity.undoLabel, { sentence: REMOVED }),
  });
}

let gameId = "";

test.afterEach(async () => {
  if (gameId !== "") {
    await retireGame(gameId);
    gameId = "";
  }
});

test.describe("as the owner", () => {
  test.use({ storageState: OWNER_STATE });

  test("removes a player, sees the row, and undoes it from the record by keyboard (AC-1, AC-5, AC-7, AC-11, AC-12, AC-16)", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    gameId = await makeGame();
    await bookDirect(gameId, 3, SEED_PLAYER_ID);
    await openGame(page, gameId);

    await removePlayer(page);

    const undoButton = undoRemoval(page);
    await expect(undoButton).toBeVisible(AFTER_SAVE);
    await expect(
      activitySection(page).getByText(REMOVED, { exact: true }),
    ).toBeVisible();

    await undoButton.focus();
    await page.keyboard.press("Enter");
    const box = confirmBox(page, activity.confirm.title);
    await expect(box).toBeVisible();
    await expect(box.getByText(REMOVED, { exact: true })).toBeVisible();
    await expect(box.getByLabel(activity.confirm.reasonOptional)).toBeVisible();
    await expect(
      box.getByRole("button", { name: activity.confirm.keep }),
    ).toBeFocused();
    const scan = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(scan.violations).toEqual([]);

    await page.keyboard.press("Tab");
    await expect(
      box.getByRole("button", { name: activity.confirm.undo, exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(box).toBeHidden(AFTER_SAVE);
    await expect(
      page.getByText(activity.confirm.done, { exact: true }).first(),
    ).toBeVisible();
    await expect(
      activitySection(page).getByText(
        fill(activity.undoOf, { sentence: REMOVED }),
        { exact: true },
      ),
    ).toBeVisible(AFTER_SAVE);
    await expect(
      activitySection(page).getByText(/^Undone by Owner · /),
    ).toBeVisible();
    await expect(undoButton).toHaveCount(0);
    expect(await playerSlot(gameId)).toBe(3);
  });

  test("Escape closes the confirm and puts focus back on the row's Undo (AC-12, AC-16)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    gameId = await makeGame();
    await bookDirect(gameId, 3, SEED_PLAYER_ID);
    await openGame(page, gameId);
    await removePlayer(page);
    const undoButton = undoRemoval(page);
    await expect(undoButton).toBeVisible(AFTER_SAVE);

    await undoButton.focus();
    await page.keyboard.press("Enter");
    const box = confirmBox(page, activity.confirm.title);
    await expect(box).toBeVisible();
    await page.keyboard.press("Escape");

    await expect(box).toBeHidden();
    await expect(undoButton).toBeFocused();
    expect(await playerSlot(gameId)).toBeUndefined();
  });

  test("undoes a removal from the toast's Undo (AC-12)", async ({ page }) => {
    test.setTimeout(90_000);
    gameId = await makeGame();
    await bookDirect(gameId, 3, SEED_PLAYER_ID);
    await openGame(page, gameId);

    await confirmRemoval(page);
    // The toast shows when the write returns, keeps the Toaster's default
    // time, and pauses while the pointer is on it (AC-12).
    const toastUndo = page.getByRole("button", {
      name: activity.undo,
      exact: true,
    });
    await expect(toastUndo).toBeVisible(AFTER_SAVE);
    await toastUndo.hover();
    const box = await toastUndo.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    await toastUndo.click();

    await expect(
      page.getByText(activity.confirm.done, { exact: true }).first(),
    ).toBeVisible(AFTER_SAVE);
    await expect.poll(() => playerSlot(gameId), AFTER_SAVE).toBe(3);
  });

  test("says the spot is taken when someone took it since, and changes nothing (AC-7, AC-10)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    gameId = await makeGame();
    await bookDirect(gameId, 3, SEED_PLAYER_ID);
    await openGame(page, gameId);
    await removePlayer(page);
    const undoButton = undoRemoval(page);
    await expect(undoButton).toBeVisible(AFTER_SAVE);
    await bookDirect(gameId, 3, SEED_OWNER_ID);

    await undoButton.click();
    const box = confirmBox(page, activity.confirm.title);
    await box
      .getByRole("button", { name: activity.confirm.undo, exact: true })
      .click();

    await expect(
      box.getByRole("alert").filter({
        hasText: fill(activity.refused.spot_taken, { slot: 3 }),
      }),
    ).toBeVisible(AFTER_SAVE);
    await expect(box).toBeVisible();
    expect(await playerSlot(gameId)).toBeUndefined();
  });

  test("Show more loads the next rows and announces how many (AC-4, AC-5, AC-16)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    gameId = await makeGame();
    // 31 rows on this game: one more than a page.
    await query(
      `insert into public.activity (club_id, action, area, actor_kind, game_id, after)
       select $1, 'game_opened', 'games', 'system', $2,
              jsonb_build_object('series_id', gen_random_uuid(), 'starts_at', now())
         from generate_series(1, 31)`,
      [SEED_CLUB_ID, gameId],
    );
    await openGame(page, gameId);
    const section = activitySection(page);
    await expect(
      section.getByText(activity.sentence.game_opened, { exact: true }),
    ).toHaveCount(30);

    // A live refresh of the game page puts the first page back (the list
    // keeps the newest server page), so press again if one landed. The
    // settled state is checked as a whole.
    const showMore = section.getByRole("button", { name: activity.showMore });
    await expect(async () => {
      if (await showMore.isVisible()) {
        await showMore.click();
      }
      await expect(
        section.getByText(activity.sentence.game_opened, { exact: true }),
      ).toHaveCount(31, { timeout: 10_000 });
      await expect(section.locator("[aria-live='polite']")).toHaveText(
        "1 more change shown",
      );
      await expect(showMore).toHaveCount(0);
    }).toPass(AFTER_SAVE);
  });

  test("the feed keeps the area filter in the address across a reload (AC-4)", async ({
    page,
  }) => {
    await page.goto("/admin/activity");
    // The chips work once the page script runs.
    await page.waitForLoadState("networkidle");
    await expect(
      page.getByRole("heading", { name: activity.feed.title, level: 1 }),
    ).toBeVisible();
    const bookings = page.getByRole("button", {
      name: activity.feed.areas.bookings,
      exact: true,
    });

    await bookings.click();

    await expect(page).toHaveURL(/[?&]area=bookings\b/, AFTER_SAVE);
    await page.reload();
    await expect(bookings).toHaveAttribute("aria-pressed", "true");
  });

  test("the feed has no WCAG AA violations and no sideways scroll (AC-16)", async ({
    page,
  }) => {
    await page.goto("/admin/activity");
    await page.waitForLoadState("networkidle");

    const scan = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();

    expect(scan.violations).toEqual([]);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test("every Undo and Show more in the game's record is at least 44 pixels each way (AC-16)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    gameId = await makeGame();
    await bookDirect(gameId, 3, SEED_PLAYER_ID);
    await openGame(page, gameId);
    await removePlayer(page);
    await expect(undoRemoval(page)).toBeVisible(AFTER_SAVE);

    const buttons = await activitySection(page).getByRole("button").all();
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      const box = await button.boundingBox();
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
  });
});

test.describe("as the seed player", () => {
  test.use({ storageState: PLAYER_STATE });

  test("the feed is for owners and helpers only (AC-3)", async ({ page }) => {
    await page.goto("/admin/activity");

    await expect(page.getByText(support.noAccess.title)).toBeVisible();
  });
});
