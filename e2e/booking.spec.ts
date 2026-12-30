import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { Client as PgClient } from "pg";
import messages from "../messages/en.json" with { type: "json" };
import { OWNER_STATE, PLAYER_STATE } from "./global-setup";

// Spec 0006, pitch booking, at the three sizes of playwright.config.ts. Each
// test makes its own free game in the seed club with the secret key (a free
// game writes no money rows, so it can be deleted), and deletes it after,
// with any walk up it added. The seed player and owner sign in through
// global-setup.ts.

if (existsSync(".env.local")) {
  loadEnvFile(".env.local");
}

const SEED_CLUB_ID = "00000000-0000-4000-8000-000000000014";
const SEED_FIELD_ID = "00000000-0000-4000-8000-0000000000f1";
const SEED_OWNER_ID = "00000000-0000-4000-8000-0000000000a1";
const SEED_PLAYER_ID = "00000000-0000-4000-8000-0000000000a2";
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const { game, ownerGame, spot } = messages;

function systemClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
    process.env.SUPABASE_SECRET_KEY ?? "",
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}

/** Fills a message's {placeholders}. */
function fill(text: string, values: Record<string, string | number>): string {
  return Object.entries(values).reduce(
    (out, [key, value]) => out.replace(`{${key}}`, String(value)),
    text,
  );
}

/** A free 7 a side game, any spot, starting this many minutes from now. */
async function makeGame(startsInMinutes = 3 * 24 * 60): Promise<string> {
  const system = systemClient();
  const { data: row, error } = await system
    .from("games")
    .insert({
      club_id: SEED_CLUB_ID,
      field_id: SEED_FIELD_ID,
      name: `Booking test ${crypto.randomUUID().slice(0, 8)}`,
      starts_at: new Date(Date.now() + startsInMinutes * 60_000).toISOString(),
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

/** Sends the realtime signal a booking write sends, as Postgres would. */
async function signalGame(gameId: string): Promise<void> {
  const db = new PgClient({
    connectionString:
      process.env.SUPABASE_DB_URL ??
      "postgresql://postgres:postgres@127.0.0.1:54422/postgres",
  });
  await db.connect();
  try {
    await db.query("select app.signal_game($1)", [gameId]);
  } finally {
    await db.end();
  }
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

/**
 * Deletes the game, its bookings and spots, and walk ups made for it. A game
 * booked through the app has activity rows, which are never deleted and keep
 * the game, its bookings and those people (spec 0007): that game is left
 * cancelled instead, so it leaves the open lists.
 */
async function deleteGame(gameId: string): Promise<void> {
  const system = systemClient();
  const { count } = await system
    .from("activity")
    .select("id", { count: "exact", head: true })
    .eq("game_id", gameId);
  if ((count ?? 0) > 0) {
    const { error } = await system
      .from("games")
      .update({ status: "cancelled" })
      .eq("id", gameId);
    expect(error).toBeNull();
    return;
  }
  const { data: rows } = await system
    .from("bookings")
    .select("person_id")
    .eq("game_id", gameId);
  const personIds = (rows ?? []).map(
    (row: { person_id: string }) => row.person_id,
  );
  await system.from("bookings").delete().eq("game_id", gameId);
  await system.from("spots").delete().eq("game_id", gameId);
  await system.from("games").delete().eq("id", gameId);
  if (personIds.length === 0) {
    return;
  }
  const { data: walkUps } = await system
    .from("club_members")
    .select("person_id")
    .eq("club_id", SEED_CLUB_ID)
    .eq("member_kind", "walk_up")
    .in("person_id", personIds);
  const ids = (walkUps ?? []).map(
    (row: { person_id: string }) => row.person_id,
  );
  if (ids.length > 0) {
    await system.from("club_members").delete().in("person_id", ids);
    await system.from("people").delete().in("id", ids);
  }
}

/** Opens a page and waits for the network to settle. */
async function open(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
}

/**
 * Opens an open game's page and waits for the live dot, which shows only
 * once the page script runs and the realtime channel joins (AC-11), so taps
 * reach React.
 */
async function openLive(page: Page, path: string): Promise<void> {
  await open(page, path);
  await expect(page.getByText(game.live, { exact: true })).toBeVisible({
    timeout: 15_000,
  });
}

function pitch(page: Page) {
  return page.getByRole("region", { name: messages.pitch.label });
}

function openSpots(page: Page) {
  return pitch(page).getByRole("button", { name: spot.openLabelAny });
}

/**
 * A confirm box: a drawer (dialog) below 768 pixels, an alert dialog from
 * 768 up.
 */
function confirmBox(page: Page, name: string) {
  return page
    .getByRole("alertdialog", { name })
    .or(page.getByRole("dialog", { name }));
}

/**
 * A save on the dev server shared by three browsers can take several
 * seconds, so waits after a save are longer than the default.
 */
const AFTER_SAVE = { timeout: 30_000 };

/** The seed player's own card on the pitch, named "Your card, Player". */
function yourCardOnPitch(page: Page) {
  return pitch(page).getByRole("button", { name: "Your card, Player" });
}

let gameId = "";

test.afterEach(async () => {
  if (gameId !== "") {
    await deleteGame(gameId);
    gameId = "";
  }
});

test.describe("as a visitor", () => {
  test("sees the pitch and open spots, but no names on taken spots (AC-1)", async ({
    page,
  }) => {
    gameId = await makeGame();
    await bookDirect(gameId, 1, SEED_OWNER_ID);

    await openLive(page, `/g/${gameId}`);

    await expect(openSpots(page)).toHaveCount(13);
    await expect(
      pitch(page).getByRole("img", { name: spot.takenLabel }),
    ).toHaveCount(1);
    await expect(
      page.getByRole("heading", {
        name: fill(game.playing, { n: 1, limit: 14 }),
      }),
    ).toBeVisible();
    await expect(page.getByText(game.signInToSee)).toBeVisible();
    await expect(page.getByText("Owner", { exact: true })).toHaveCount(0);
  });

  test("tapping a spot goes to sign in and keeps the spot in the return path (AC-10)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    gameId = await makeGame();
    await openLive(page, `/g/${gameId}`);

    await openSpots(page).nth(4).click();

    // The address changes once the sign in page has rendered, which the
    // shared dev server can take a while to do.
    await expect(page).toHaveURL(/\/sign-in\?/, AFTER_SAVE);
    const next = new URL(page.url()).searchParams.get("next");
    expect(next).toBe(`/g/${gameId}?spot=5`);
  });
});

test.describe("as a player", () => {
  test.use({ storageState: PLAYER_STATE });

  test("books a tapped spot, sees their own row, then leaves (AC-1, AC-2, AC-6)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    gameId = await makeGame();
    await openLive(page, `/g/${gameId}`);
    await expect(page.getByText(game.nobodyYet)).toBeVisible();

    const target = openSpots(page).nth(2);
    await target.click();
    await expect(target).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: game.bookThis }).click();

    await expect(yourCardOnPitch(page)).toBeVisible(AFTER_SAVE);
    await expect(
      page.getByTestId("player-list").getByText("Player (you)"),
    ).toBeVisible();
    // Booked: open spots are a still picture until Move spot.
    await expect(openSpots(page)).toHaveCount(0);
    await expect(
      pitch(page).getByRole("img", { name: spot.openStillAny }),
    ).toHaveCount(13);
    expect(await playerSlot(gameId)).toBe(3);

    // The phone shows the short word, so the button is named by it there.
    await page
      .getByRole("button", {
        name: new RegExp(`^(${game.leave}|${game.leaveShort})$`),
      })
      .first()
      .click();
    const dialog = confirmBox(page, game.leaveConfirmTitle);
    await dialog.getByRole("button", { name: game.leaveConfirm }).click();

    await expect(openSpots(page)).toHaveCount(14, AFTER_SAVE);
    await expect(page.getByText(game.nobodyYet)).toBeVisible();
    expect(await playerSlot(gameId)).toBeUndefined();
  });

  test("closing the leave confirm with Escape gives focus back to Leave (spec 0011 AC-33)", async ({
    page,
  }) => {
    gameId = await makeGame();
    await bookDirect(gameId, 3, SEED_PLAYER_ID);
    await openLive(page, `/g/${gameId}`);

    const leave = page
      .getByRole("button", {
        name: new RegExp(`^(${game.leave}|${game.leaveShort})$`),
      })
      .and(page.locator(":visible"))
      .first();
    await leave.focus();
    await page.keyboard.press("Enter");
    const dialog = confirmBox(page, game.leaveConfirmTitle);
    // Focus starts on the safe choice.
    await expect(
      dialog.getByRole("button", { name: game.leaveCancel }),
    ).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(leave).toBeFocused();
  });

  test("never shows you as not booked between Saving and your card (AC-2)", async ({
    page,
  }) => {
    gameId = await makeGame();
    await openLive(page, `/g/${gameId}`);
    // Records each look of the page from the tap on: saving, booked, or
    // neither (you as not booked).
    await page.evaluate(() => {
      const looks: string[] = [];
      const look = () => {
        const text = document.body.innerText;
        const card = document.querySelector(
          '[aria-label="Pitch"] [aria-label^="Your card"]',
        );
        return card !== null
          ? "booked"
          : text.includes("Saving your spot")
            ? "saving"
            : "neither";
      };
      new MutationObserver(() => {
        const now = look();
        if (looks.at(-1) !== now) {
          looks.push(now);
        }
      }).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
      (window as unknown as { __looks: string[] }).__looks = looks;
    });

    await page.getByRole("button", { name: game.book, exact: true }).click();
    // Saving now lasts until the refreshed page lands, which the shared dev
    // server can take over 10 seconds to render.
    await expect(yourCardOnPitch(page)).toBeVisible({ timeout: 30_000 });

    const looks = await page.evaluate(
      () => (window as unknown as { __looks: string[] }).__looks,
    );
    // Regression: settle() once ran outside the transition, so the saving
    // card dropped before the refreshed page arrived.
    expect(looks.slice(looks.indexOf("saving"))).toEqual(["saving", "booked"]);
  });

  test("Book a spot with nothing picked takes the lowest open spot (AC-3)", async ({
    page,
  }) => {
    gameId = await makeGame();
    await bookDirect(gameId, 1, SEED_OWNER_ID);
    await openLive(page, `/g/${gameId}`);

    await page.getByRole("button", { name: game.book, exact: true }).click();

    await expect(yourCardOnPitch(page)).toBeVisible(AFTER_SAVE);
    await expect.poll(() => playerSlot(gameId)).toBe(2);
  });

  test("sees names on taken spots as an active member (AC-1)", async ({
    page,
  }) => {
    gameId = await makeGame();
    await bookDirect(gameId, 3, SEED_OWNER_ID);

    await openLive(page, `/g/${gameId}`);

    await expect(
      page.getByTestId("player-list").getByText("Owner", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(game.signInToSee)).toHaveCount(0);
  });

  test("a started game says booking is closed and offers no open spot buttons (AC-9)", async ({
    page,
  }) => {
    gameId = await makeGame(-5);

    await open(page, `/g/${gameId}`);

    await expect(page.getByText(game.started)).toBeVisible();
    await expect(openSpots(page)).toHaveCount(0);
  });

  test("updates live, without a reload, when someone else books (AC-11)", async ({
    page,
  }) => {
    gameId = await makeGame();
    await openLive(page, `/g/${gameId}`);

    await bookDirect(gameId, 6, SEED_OWNER_ID);
    await signalGame(gameId);

    // About 2 seconds in use (AC-11); the dev server shared by three
    // browsers renders the refresh more slowly, so the wait allows 10.
    await expect(openSpots(page)).toHaveCount(13, { timeout: 10_000 });
    await expect(
      page.getByTestId("player-list").getByText("Owner", { exact: true }),
    ).toBeVisible();
  });

  test("the booked game page has no WCAG AA violations (AC-18)", async ({
    page,
  }) => {
    gameId = await makeGame();
    await bookDirect(gameId, 2, SEED_PLAYER_ID);
    await openLive(page, `/g/${gameId}`);
    await expect(yourCardOnPitch(page)).toBeVisible();

    const results = await new AxeBuilder({ page })
      .withTags(WCAG_TAGS)
      .analyze();

    expect(results.violations).toEqual([]);
  });

  test("every open spot is at least 44 pixels each way (AC-18)", async ({
    page,
  }) => {
    gameId = await makeGame();
    await openLive(page, `/g/${gameId}`);

    const sides = await openSpots(page).evaluateAll((buttons) =>
      buttons.map((button) => {
        const rect = button.getBoundingClientRect();
        return Math.min(rect.width, rect.height);
      }),
    );
    expect(sides).toHaveLength(14);
    for (const side of sides) {
      expect(side).toBeGreaterThanOrEqual(44);
    }
  });
});

test.describe("as the owner", () => {
  test.use({ storageState: OWNER_STATE });

  test("adds a walk up, sees them tagged in the list, then removes them (AC-12, AC-13, AC-15)", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    gameId = await makeGame();
    const name = `Walk ${crypto.randomUUID().slice(0, 6)}`;
    await openLive(page, `/admin/games/${gameId}`);
    await expect(
      page.getByText(fill(ownerGame.booked, { n: 0, limit: 14 })).first(),
    ).toBeVisible();

    await page.getByRole("button", { name: ownerGame.addOpen }).click();
    const sheet = page.getByRole("dialog", { name: ownerGame.add.title });
    await sheet.getByRole("combobox", { name: ownerGame.add.spot }).click();
    await page.getByRole("option", { name: /^Spot 4\b/ }).click();
    await sheet.getByRole("button", { name: ownerGame.add.walkUp }).click();
    await sheet.getByLabel(ownerGame.add.name, { exact: true }).fill(name);
    await sheet.getByRole("button", { name: ownerGame.add.save }).click();

    // The sheet stays open until the refreshed list shows the player.
    await expect(sheet).toBeHidden(AFTER_SAVE);
    const removeButton = page.getByRole("button", {
      name: fill(ownerGame.list.removeLabel, { name }),
    });
    // The row of the Players list, not the card on the pitch or the toast.
    const row = page.getByRole("listitem").filter({ has: removeButton });
    await expect(row).toBeVisible(AFTER_SAVE);
    await expect(row.getByText(ownerGame.walkUp)).toBeVisible();
    await expect(
      page.getByText(fill(ownerGame.booked, { n: 1, limit: 14 })).first(),
    ).toBeVisible();

    await removeButton.click();
    await confirmBox(page, fill(ownerGame.remove.title, { name }))
      .getByRole("button", { name: ownerGame.remove.confirm, exact: true })
      .click();

    // The confirm stays open until the refreshed list lands.
    await expect(
      confirmBox(page, fill(ownerGame.remove.title, { name })),
    ).toBeHidden(AFTER_SAVE);
    await expect(row).toHaveCount(0);
    await expect(page.getByText(ownerGame.empty)).toBeVisible();
  });

  test("an ended game says bookings can not change and hides Add a player (AC-15)", async ({
    page,
  }) => {
    gameId = await makeGame(-200);

    await open(page, `/admin/games/${gameId}`);

    await expect(page.getByText(ownerGame.ended)).toBeVisible();
    await expect(
      page.getByRole("button", { name: ownerGame.addOpen }),
    ).toHaveCount(0);
  });
});
