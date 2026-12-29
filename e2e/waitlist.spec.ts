import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import messages from "../messages/en.json" with { type: "json" };
import { OWNER_STATE } from "./global-setup";
import {
  clearAll,
  expectSound,
  fill,
  freeSpot,
  fullGame,
  openLive,
  placesOf,
  player,
  query,
  savedQueue,
  slotOf,
} from "./waitlist-kit";

// Spec 0010, the owner's queue and settings (AC-17 to AC-21, AC-24, AC-25).
// The order tests make a free game in the seed club with three walk ups
// waiting, and clear it after. The rest use a full game with members of
// their own waiting (waitlist-kit.ts).

if (existsSync(".env.local")) {
  loadEnvFile(".env.local");
}

const SEED_CLUB_ID = "00000000-0000-4000-8000-000000000014";
const SEED_FIELD_ID = "00000000-0000-4000-8000-0000000000f1";
const SEED_OWNER_ID = "00000000-0000-4000-8000-0000000000a1";
const { activity, game, ownerGame, waitlist } = messages;

type Queue = {
  readonly gameId: string;
  readonly personIds: readonly string[];
  readonly names: readonly [string, string, string];
};

function systemClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
    process.env.SUPABASE_SECRET_KEY ?? "",
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}

/** An open game in three days with three walk ups waiting, in name order. */
async function makeQueue(): Promise<Queue> {
  const system = systemClient();
  const tag = crypto.randomUUID().slice(0, 4);
  // Walk ups that moved stay in the club, so they sort after the seed people.
  const names = [`Wan ${tag}`, `Yus ${tag}`, `Zul ${tag}`] as const;
  const gameId = crypto.randomUUID();
  const people = names.map((name) => ({ id: crypto.randomUUID(), name }));
  const writes = [
    () =>
      system.from("games").insert({
        id: gameId,
        club_id: SEED_CLUB_ID,
        field_id: SEED_FIELD_ID,
        name: `Waitlist test ${tag}`,
        starts_at: new Date(Date.now() + 3 * 24 * 60 * 60_000).toISOString(),
        players_per_side: 7,
        formation: "2-3-1",
        price_sen: 0,
        player_limit: 14,
        positions_matter: false,
        keepers_open_hours: 0,
      }),
    () =>
      system.from("spots").insert(
        Array.from({ length: 14 }, (_, index) => ({
          club_id: SEED_CLUB_ID,
          game_id: gameId,
          slot_no: index + 1,
          role: "any",
        })),
      ),
    () =>
      system
        .from("people")
        .insert(people.map(({ id, name }) => ({ id, full_name: name }))),
    () =>
      system.from("club_members").insert(
        people.map(({ id, name }) => ({
          club_id: SEED_CLUB_ID,
          person_id: id,
          member_kind: "walk_up",
          display_name: name,
        })),
      ),
    () =>
      system.from("waitlist_entries").insert(
        people.map(({ id }, index) => ({
          club_id: SEED_CLUB_ID,
          game_id: gameId,
          person_id: id,
          added_by_person_id: SEED_OWNER_ID,
          position: index + 1,
        })),
      ),
  ];
  for (const write of writes) {
    expect((await write()).error).toBeNull();
  }
  return { gameId, personIds: people.map(({ id }) => id), names };
}

/**
 * Deletes the game and its walk ups. A move leaves activity rows, which are
 * never deleted (spec 0007): that game is closed and cancelled instead.
 */
async function clearQueue({ gameId, personIds }: Queue): Promise<void> {
  const system = systemClient();
  const { count } = await system
    .from("activity")
    .select("id", { count: "exact", head: true })
    .eq("game_id", gameId);
  if ((count ?? 0) > 0) {
    await system
      .from("waitlist_entries")
      .update({ status: "closed", ended_at: new Date().toISOString() })
      .eq("game_id", gameId)
      .eq("status", "waiting");
    // In the past too, so it leaves the games list (waitlist-kit.ts).
    await system
      .from("games")
      .update({
        status: "cancelled",
        starts_at: new Date(Date.now() - 3 * 24 * 60 * 60_000).toISOString(),
      })
      .eq("id", gameId);
    return;
  }
  await system.from("waitlist_entries").delete().eq("game_id", gameId);
  await system.from("spots").delete().eq("game_id", gameId);
  await system.from("games").delete().eq("id", gameId);
  await system.from("club_members").delete().in("person_id", personIds);
  await system.from("people").delete().in("id", personIds);
}

/** Opens the owner's game page once its script runs (the live dot shows). */
async function openGame(page: Page, gameId: string): Promise<void> {
  await page.goto(`/admin/games/${gameId}`);
  await expect(page.getByText(game.live, { exact: true })).toBeVisible({
    timeout: 15_000,
  });
}

function waitingRows(page: Page) {
  return page.getByTestId("waitlist-manager").getByRole("listitem");
}

/** The waiting names in their saved order. */
async function savedOrder(gameId: string): Promise<readonly string[]> {
  const { data } = await systemClient()
    .from("waitlist_entries")
    .select("people!waitlist_entries_person_id_fkey (full_name)")
    .eq("game_id", gameId)
    .order("position");
  const rows = (data ?? []) as unknown as { people: { full_name: string } }[];
  return rows.map((row) => row.people.full_name);
}

/**
 * A save on a busy machine can take several seconds, so waits after a save
 * are longer than the default (as in booking.spec.ts).
 */
const AFTER_SAVE = { timeout: 30_000 };

test.use({ storageState: OWNER_STATE });
test.describe.configure({ timeout: 90_000 });

let queue: Queue | undefined;

test.afterEach(async () => {
  if (queue !== undefined) {
    await clearQueue(queue);
    queue = undefined;
  }
  await clearAll();
});

test("Move down by keyboard saves the new order (AC-18, AC-28)", async ({
  page,
}) => {
  queue = await makeQueue();
  const { gameId, names } = queue;
  const [wan, yus, zul] = names;
  await openGame(page, gameId);
  await expect(waitingRows(page)).toContainText([wan, yus, zul]);

  await page
    .getByRole("button", {
      name: waitlist.manager.downLabel.replace("{name}", wan),
    })
    .focus();
  await page.keyboard.press("Enter");

  await expect(waitingRows(page)).toContainText([yus, wan, zul]);
  await expect
    .poll(() => savedOrder(gameId), AFTER_SAVE)
    .toEqual([yus, wan, zul]);
});

test("keys on a waiting row never show an order that is not saved (AC-18)", async ({
  page,
}) => {
  queue = await makeQueue();
  const { gameId, names } = queue;
  await openGame(page, gameId);
  await expect(waitingRows(page)).toContainText([...names]);

  // Motion's own keyboard mode: Space grabs, an arrow moves, Space drops.
  await waitingRows(page).first().focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");

  await expect(waitingRows(page)).toContainText([...names]);
  expect(await savedOrder(gameId)).toEqual(names);
  // The row is no stop of its own: its buttons are the keyboard way.
  await expect(waitingRows(page).first()).not.toHaveAttribute("tabindex");
});

test("a row dragged by its grip saves the new order (AC-18)", async ({
  page,
}) => {
  queue = await makeQueue();
  const { gameId, names } = queue;
  const [wan, yus, zul] = names;
  await openGame(page, gameId);
  await expect(waitingRows(page)).toContainText([wan, yus, zul]);

  await waitingRows(page)
    .nth(1)
    .evaluate((row) => row.scrollIntoView({ block: "center" }));
  const grip = await waitingRows(page)
    .nth(2)
    .getByTestId("waiting-grip")
    .boundingBox();
  const top = await waitingRows(page).first().boundingBox();
  if (grip === null || top === null) {
    throw new Error("the rows are not on the screen");
  }
  const x = grip.x + grip.width / 2;
  await page.mouse.move(x, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, top.y, { steps: 40 });
  // Rows swap one at a time as the pointer moves, so keep moving up a little
  // until the row is first.
  let y = top.y;
  await expect
    .poll(async () => {
      y -= 1;
      await page.mouse.move(x, y);
      return waitingRows(page).first().innerText();
    }, AFTER_SAVE)
    .toContain(zul);
  await page.mouse.up();

  await expect
    .poll(() => savedOrder(gameId), AFTER_SAVE)
    .toEqual([zul, wan, yus]);
});

test("shows who is offered a spot; Book in now on it asks first, and they keep their place (AC-17, AC-21)", async ({
  page,
  browser,
  baseURL,
}) => {
  const full = await fullGame();
  const holder = await player(browser, baseURL, "holder");
  const other = await player(browser, baseURL, "bookedIn");
  await holder.join(full);
  await other.join(full);
  await freeSpot(full, 4);
  await openLive(page, `/admin/games/${full.id}`);

  await expect(waitingRows(page)).toHaveCount(2);
  await expect(waitingRows(page).first()).toContainText(holder.name);
  await expect(waitingRows(page).first()).toContainText(
    waitlist.manager.state.offered.replace(" {time}", ""),
  );
  await expect(waitingRows(page).first()).toContainText(
    fill(ownerGame.phoneEnd, { last4: holder.phone.slice(-4) }),
  );
  await expectSound(page);

  await page
    .getByRole("button", {
      name: fill(waitlist.manager.bookInLabel, { name: other.name }),
    })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: `offered to ${holder.name}` })
    .click();
  await expect(
    page.getByText(fill(waitlist.override.title, { name: holder.name })),
  ).toBeVisible();
  // Asking saves nothing.
  expect(await slotOf(full, other.personId)).toBeUndefined();
  await page.getByRole("button", { name: waitlist.override.confirm }).click();

  await expect.poll(() => slotOf(full, other.personId), AFTER_SAVE).toBe(4);
  expect(await placesOf(full, other.personId)).toEqual(["booked"]);
  expect(await placesOf(full, holder.personId)).toEqual(["waiting"]);
  await expect(waitingRows(page)).toHaveCount(1, AFTER_SAVE);
});

test("removes a player after a confirm, and Undo gives them their old place (AC-20, AC-24)", async ({
  page,
  browser,
  baseURL,
}) => {
  const full = await fullGame();
  const first = await player(browser, baseURL, "first");
  const removed = await player(browser, baseURL, "removed");
  const third = await player(browser, baseURL, "third");
  for (const one of [first, removed, third]) {
    await one.join(full);
  }
  await openLive(page, `/admin/games/${full.id}`);
  const before = [first.name, removed.name, third.name];
  await expect(waitingRows(page)).toContainText(before);

  await page
    .getByTestId("waitlist-manager")
    .getByRole("button", {
      name: fill(ownerGame.list.removeLabel, { name: removed.name }),
    })
    .click();
  const title = fill(waitlist.manager.remove.title, { name: removed.name });
  const box = page
    .getByRole("alertdialog", { name: title })
    .or(page.getByRole("dialog", { name: title }));
  await expect(box).toBeVisible();
  expect(await savedQueue(full)).toEqual(before);
  await box
    .getByRole("button", { name: waitlist.manager.remove.confirm })
    .click();
  await expect(
    page.locator("[data-sonner-toast]").filter({
      hasText: fill(waitlist.manager.removed, { name: removed.name }),
    }),
  ).toContainText(activity.undo, AFTER_SAVE);

  await expect(waitingRows(page)).toContainText(
    [first.name, third.name],
    AFTER_SAVE,
  );
  expect(await savedQueue(full)).toEqual([first.name, third.name]);

  // Undone from the Activity list: the toast leaves after 4 seconds, which a
  // slow refresh can use up while the confirm box still covers it.
  await page
    .getByRole("listitem")
    .filter({ hasText: `Removed ${removed.name} from the waitlist` })
    .getByRole("button", { name: activity.undo })
    .click();
  await page
    .getByRole("dialog", { name: activity.confirm.title })
    .or(page.getByRole("alertdialog", { name: activity.confirm.title }))
    .getByRole("button", { name: activity.undo })
    .click();
  await expect(waitingRows(page)).toContainText(before, AFTER_SAVE);
  expect(await savedQueue(full)).toEqual(before);
});

test("adds a new walk up last on the waitlist (AC-19)", async ({
  page,
  browser,
  baseURL,
}) => {
  const full = await fullGame();
  const first = await player(browser, baseURL, "second");
  await first.join(full);
  await openLive(page, `/admin/games/${full.id}`);
  const name = `Zz walk ${crypto.randomUUID().slice(0, 4)}`;

  await page.getByRole("button", { name: waitlist.manager.add }).click();
  const dialog = page.getByRole("dialog", { name: waitlist.manager.add });
  await dialog.getByRole("button", { name: ownerGame.add.walkUp }).click();
  await dialog.getByLabel(ownerGame.add.name, { exact: true }).fill(name);
  await dialog.getByRole("button", { name: waitlist.manager.add }).click();

  await expect(waitingRows(page)).toContainText([first.name, name], AFTER_SAVE);
  await expect(waitingRows(page).last()).toContainText(ownerGame.walkUp);
  await expect(waitingRows(page).last()).toContainText(
    waitlist.manager.state.noPhone,
  );
  expect(await savedQueue(full)).toEqual([first.name, name]);
});

test("a helper with only the games power sees the queue without its tools (AC-17)", async ({
  browser,
  baseURL,
}) => {
  const full = await fullGame();
  const waiting = await player(browser, baseURL, "ahead");
  await waiting.join(full);
  const helper = await player(browser, baseURL, "gamesHelper");
  await query(
    `with helper as (
       update public.club_members set role = 'helper' where person_id = $1
       returning id, club_id
     )
     insert into public.helper_powers (club_id, member_id, power)
     select club_id, id, 'games' from helper
     on conflict do nothing`,
    [helper.personId],
  );
  await openLive(helper.page, `/admin/games/${full.id}`);

  await expect(waitingRows(helper.page)).toContainText([waiting.name]);
  await expect(
    helper.page.getByTestId("waitlist-manager").getByRole("button"),
  ).toHaveCount(0);
});

test("the waitlist settings refuse values past the limits and save good ones (AC-25)", async ({
  page,
}) => {
  await page.goto("/admin/settings/payments");
  await page.waitForLoadState("networkidle");
  const form = page.getByRole("form", { name: waitlist.settings.title });
  const minutes = form.getByLabel(waitlist.settings.offerMinutes);
  const save = form.getByRole("button", { name: waitlist.settings.save });
  // The three sizes share the seed club, so what is saved is what it had.
  const before = await minutes.inputValue();

  await minutes.fill("14");
  await save.click();
  await expect(form.getByRole("alert")).toContainText(/Use 15 to 1,?440/);
  await expect(minutes).toHaveAttribute("aria-invalid", "true");

  await minutes.fill(before);
  await save.click();
  await expect(page.getByText(waitlist.settings.saved)).toBeVisible(AFTER_SAVE);
  await expect(form.getByRole("alert")).toHaveCount(0);
  await expectSound(page);
});
