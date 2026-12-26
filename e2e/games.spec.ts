import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import messages from "../messages/en.json" with { type: "json" };
import { OWNER_STATE, PLAYER_STATE } from "./global-setup";

// Spec 0005, game creation: the new game form, the owner view, the game page
// and the list, at the three sizes of playwright.config.ts. The create flow
// makes a game in the seed club and cancels it. Its activity rows keep the
// game (spec 0007), so cleanup leaves it cancelled, off the open list.

const SEED_GAME = "/g/00000000-0000-4000-8000-0000000000b1";
const { gameForm, ownerGame, games, game, support } = messages;

// The local Supabase address and keys. In CI they arrive as real values.
if (existsSync(".env.local")) {
  loadEnvFile(".env.local");
}

const SEED_CLUB_ID = "00000000-0000-4000-8000-000000000014";
const SEED_FIELD_ID = "00000000-0000-4000-8000-0000000000f1";
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

function systemClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
    process.env.SUPABASE_SECRET_KEY ?? "",
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}

/**
 * Removes a game this spec made, with its spots. Nobody booked it. A game
 * made through the app has activity rows, which are never deleted and keep
 * the game (spec 0007), so that one is left cancelled instead.
 */
async function deleteTestGame(gameId: string): Promise<void> {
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
  await system.from("spots").delete().eq("game_id", gameId);
  const { error } = await system.from("games").delete().eq("id", gameId);
  expect(error).toBeNull();
}

/** A club date some days from today, in club time (UTC+8). */
function clubDate(daysAhead: number): string {
  const now = new Date(Date.now() + 8 * 3_600_000);
  now.setUTCDate(now.getUTCDate() + daysAhead);
  return now.toISOString().slice(0, 10);
}

async function sidewaysOverflow(page: Page): Promise<number> {
  await page.evaluate(() => document.fonts.ready);
  return page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
}

/** Opens a form page and waits for it to hydrate, so typing is kept. */
async function openForm(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
}

/** Picks Seed Field. It is preselected only when it is the club's only field. */
async function pickSeedField(page: Page): Promise<void> {
  await page.getByRole("combobox", { name: gameForm.field }).click();
  await page.getByRole("option", { name: "Seed Field" }).click();
}

async function pickStart(page: Page, clock: RegExp): Promise<void> {
  await page.getByRole("combobox", { name: gameForm.start }).click();
  await page.getByRole("option", { name: clock }).click();
}

test.describe("as the owner", () => {
  test.use({ storageState: OWNER_STATE });

  test("the new game form opens with the club's defaults (AC-1)", async ({
    page,
  }) => {
    await openForm(page, "/admin/games/new");

    await expect(
      page.getByRole("heading", { level: 1, name: gameForm.new }),
    ).toBeVisible();
    await page.getByRole("combobox", { name: gameForm.field }).click();
    await expect(
      page.getByRole("option", { name: "Seed Field" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "7", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      page.getByRole("button", { name: "2-3-1", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByLabel(gameForm.spots, { exact: true })).toHaveValue(
      "14",
    );
    await expect(page.getByLabel(gameForm.date)).toHaveValue("");
    await expect(page.getByLabel(gameForm.price)).toHaveValue("");
    await expect(
      page.getByRole("switch", { name: gameForm.repeat }),
    ).not.toBeChecked();
    await expect(
      page.getByRole("switch", { name: gameForm.positions }),
    ).toBeChecked();
  });

  test("an empty submit names each missing field and focuses Date (AC-3, AC-16)", async ({
    page,
  }) => {
    await openForm(page, "/admin/games/new");
    await pickSeedField(page);

    await page.getByRole("button", { name: gameForm.create }).click();

    await expect(page.getByText(gameForm.err.required)).toHaveCount(3);
    await expect(page.getByLabel(gameForm.date)).toBeFocused();
    await expect(page.getByLabel(gameForm.date)).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await expect(page).toHaveURL(/\/admin\/games\/new$/);
  });

  test("11 a side offers its own formations and resets the spots (AC-16)", async ({
    page,
  }) => {
    await openForm(page, "/admin/games/new");

    await page.getByRole("button", { name: "11", exact: true }).click();

    for (const formation of ["4-4-2", "4-3-3", "4-2-3-1", "3-5-2"]) {
      await expect(
        page.getByRole("button", { name: formation, exact: true }),
      ).toBeVisible();
    }
    await expect(
      page.getByRole("button", { name: "4-4-2", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      page.getByRole("button", { name: "2-3-1", exact: true }),
    ).toHaveCount(0);
    await expect(page.getByLabel(gameForm.spots, { exact: true })).toHaveValue(
      "22",
    );
  });

  test("a price that is not an amount shows the amount message (AC-3)", async ({
    page,
  }) => {
    await openForm(page, "/admin/games/new");
    await pickSeedField(page);
    await page.getByLabel(gameForm.date).fill(clubDate(3));
    await pickStart(page, /^9:00\sPM$/u);

    await page.getByLabel(gameForm.price).fill("RM15");
    await page.getByRole("button", { name: gameForm.create }).click();

    await expect(page.getByText(gameForm.err.maxMoney)).toBeVisible();
    await expect(page).toHaveURL(/\/admin\/games\/new$/);
  });

  test("an owner creates a game, a visitor sees it, and the owner cancels it (AC-1, AC-8, AC-12, AC-13, AC-14)", async ({
    page,
    browser,
  }, testInfo) => {
    // One long flow across two sessions: give it three times the usual time.
    test.slow();
    const name = `E2E ${testInfo.project.name} ${Date.now().toString(36)}`;
    await openForm(page, "/admin/games/new");

    await page.getByLabel(gameForm.name).fill(name);
    await pickSeedField(page);
    await page.getByLabel(gameForm.date).fill(clubDate(3));
    await pickStart(page, /^9:00\sPM$/u);
    await page.getByLabel(gameForm.price).fill("15");
    await page.getByRole("button", { name: gameForm.create }).click();

    // The owner view opens only once the server has saved the game.
    await page.waitForURL(/\/admin\/games\/[0-9a-f-]{36}$/);
    const gameId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
    try {
      // The first visit to the owner view may compile it in dev, so wait longer.
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible({
        timeout: 15_000,
      });
      await expect(
        page.getByRole("button", { name: ownerGame.copy }),
      ).toBeVisible();

      // A visitor, signed out, opens the game's own link.
      // An empty storage state: test.use would otherwise give it the owner.
      const visitor = await browser.newContext({
        storageState: { cookies: [], origins: [] },
      });
      const visitorPage = await visitor.newPage();
      await visitorPage.goto(`/g/${gameId}`);
      await expect(
        visitorPage.getByRole("heading", { level: 1, name }),
      ).toBeVisible();
      await expect(
        visitorPage.getByText(game.spotsLeftOf.replace("{limit}", "14")),
      ).toBeVisible();
      await expect(visitorPage.getByText("MYR\u00a015.00")).toBeVisible();
      await expect(visitorPage).toHaveTitle(new RegExp(`^${name} · `));
      await expect(
        visitorPage.getByRole("link", { name: game.manage }),
      ).toHaveCount(0);

      // The game is on the list and its card opens the game page.
      await visitorPage.goto("/");
      await visitorPage.getByRole("link", { name: new RegExp(name) }).click();
      await visitorPage.waitForURL(`**/g/${gameId}`);

      // The owner cancels it.
      await page.getByRole("button", { name: ownerGame.cancel.open }).click();
      const dialog = page.getByRole("alertdialog", {
        name: ownerGame.cancel.title,
      });
      await expect(dialog).toBeVisible();
      await expect(
        dialog.getByRole("button", { name: ownerGame.keep }),
      ).toBeVisible();
      await dialog
        .getByRole("button", { name: ownerGame.cancel.confirm })
        .click();
      // Success shows only after the server saved, then the page reads again.
      await expect(page.getByText(ownerGame.cancel.done)).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByText(ownerGame.cancelledBanner)).toBeVisible({
        timeout: 15_000,
      });
      await expect(
        page
          .getByRole("main")
          .getByRole("link", { name: ownerGame.viewAsPlayer }),
      ).toHaveAttribute("href", `/g/${gameId}`);

      // The visitor now reads it as cancelled.
      await visitorPage.reload();
      await expect(visitorPage.getByText(game.cancelled)).toBeVisible();
      await visitor.close();
    } finally {
      await deleteTestGame(gameId);
    }
  });

  test("the edit form of a booked game locks the format (AC-6)", async ({
    page,
  }) => {
    await page.goto("/admin/games/00000000-0000-4000-8000-0000000000b1/edit");

    await expect(
      page.getByRole("heading", { level: 1, name: gameForm.edit }),
    ).toBeVisible();
    await expect(page.getByText(gameForm.formatLocked)).toBeVisible();
  });

  test("a change and then Cancel asks before leaving (AC-16)", async ({
    page,
  }) => {
    await openForm(
      page,
      "/admin/games/00000000-0000-4000-8000-0000000000b1/edit",
    );
    await page.getByLabel(gameForm.price).fill("16");

    await page
      .getByRole("button", { name: gameForm.cancel, exact: true })
      .click();

    const dialog = page.getByRole("alertdialog", {
      name: gameForm.leave.title,
    });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: gameForm.leave.stay }),
    ).toBeFocused();
    await dialog.getByRole("button", { name: gameForm.leave.stay }).click();
    await expect(page.getByLabel(gameForm.price)).toHaveValue("16");
  });

  test("the new game form and the owner view fit 320 wide (AC-16)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    for (const path of [
      "/admin/games/new",
      "/admin/games/00000000-0000-4000-8000-0000000000b1",
    ]) {
      await page.goto(path);
      expect(await sidewaysOverflow(page)).toBeLessThanOrEqual(0);
    }
  });
});

test.describe("as the seed player", () => {
  test.use({ storageState: PLAYER_STATE });

  test("the new game form is for owners only (AC-15)", async ({ page }) => {
    await openForm(page, "/admin/games/new");

    await expect(
      page.getByRole("heading", { name: support.noAccess.title }),
    ).toBeVisible();
    await expect(page.getByLabel(gameForm.price)).toHaveCount(0);
  });

  test("the seed game card says You're in (AC-11)", async ({ page }) => {
    await page.goto("/");

    const card = page.getByRole("link").filter({ hasText: messages.status.in });
    await expect(card.first()).toBeVisible();
  });
});

test.describe("as a visitor", () => {
  test("a cancelled game card on the list keeps AA contrast (AC-11, AC-16)", async ({
    page,
  }, testInfo) => {
    const name = `E2E cancelled ${testInfo.project.name} ${Date.now().toString(36)}`;
    const { data, error } = await systemClient()
      .from("games")
      .insert({
        club_id: SEED_CLUB_ID,
        field_id: SEED_FIELD_ID,
        name,
        starts_at: new Date(Date.now() + 4 * 86_400_000).toISOString(),
        players_per_side: 7,
        formation: "2-3-1",
        price_sen: 1500,
        player_limit: 14,
        status: "cancelled",
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    const gameId = data?.id ?? "";
    try {
      await page.goto("/");
      const card = page.getByRole("link", { name: new RegExp(name) });
      await expect(card).toContainText(games.cancelled);

      const results = await new AxeBuilder({ page })
        .include(`a[href="/g/${gameId}"]`)
        .withTags(WCAG_TAGS)
        .analyze();

      expect(results.violations.map((violation) => violation.id)).toEqual([]);
    } finally {
      await deleteTestGame(gameId);
    }
  });

  test("the seed game shows three taken spots with no names (AC-13)", async ({
    page,
  }) => {
    await page.goto(SEED_GAME);

    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("img", { name: /^Taken/ })).toHaveCount(3);
    await expect(page.getByText(/Seed (Owner|Player)/)).toHaveCount(0);
    await expect(
      page.getByText(game.spotsLeftOf.replace("{limit}", "14")),
    ).toBeVisible();
  });

  for (const path of [
    "/g/not-an-id",
    "/g/6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f",
  ]) {
    test(`${path} shows the not found screen in the player shell (AC-13)`, async ({
      page,
    }) => {
      const response = await page.goto(path);

      expect(response?.status()).toBe(404);
      await expect(
        page.getByRole("heading", { level: 1, name: support.notFound.title }),
      ).toBeVisible();
      await expect(
        page.getByRole("navigation", { name: messages.shell.nav.label }),
      ).toBeVisible();
    });
  }

  test("the list shows each game's format and spots (AC-11)", async ({
    page,
  }) => {
    await page.goto("/");

    await expect(
      page.getByRole("heading", { level: 1, name: games.title }),
    ).toBeVisible();
    await expect(page.getByText(/7 vs 7/).first()).toBeVisible();
    await expect(page.getByText(/spots? left/).first()).toBeVisible();
  });

  test("the game page fits 320 wide (AC-16)", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(SEED_GAME);

    expect(await sidewaysOverflow(page)).toBeLessThanOrEqual(0);
  });
});
