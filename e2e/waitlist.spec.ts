import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import messages from "../messages/en.json" with { type: "json" };
import { OWNER_STATE } from "./global-setup";

// Spec 0010, the owner's queue (AC-18): the order on screen is always the
// saved order. Each test makes its own free game in the seed club with three
// walk ups waiting, and clears it after.

if (existsSync(".env.local")) {
  loadEnvFile(".env.local");
}

const SEED_CLUB_ID = "00000000-0000-4000-8000-000000000014";
const SEED_FIELD_ID = "00000000-0000-4000-8000-0000000000f1";
const SEED_OWNER_ID = "00000000-0000-4000-8000-0000000000a1";
const { game, waitlist } = messages;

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
    await system.from("games").update({ status: "cancelled" }).eq("id", gameId);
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
