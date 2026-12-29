import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { createClient } from "@supabase/supabase-js";
import { expect, test, type Page } from "@playwright/test";
import messages from "../messages/en.json" with { type: "json" };
import { OWNER_STATE, PLAYER_STATE } from "./global-setup";

// Spec 0004 in the browser, at phone, tablet and laptop sizes: AC-1 (sign up
// lands on the next page with the card made), AC-3 (a bad number sends no
// code), AC-4 (a wrong code is named and cleared), AC-14 (who opens the admin
// pages), AC-18 (the players list shows the last 4 digits only) and AC-20
// (focus moves to each step's heading).

if (existsSync(".env.local")) {
  loadEnvFile(".env.local");
}

const { signIn, card, players } = messages;
const SEED_CLUB_ID = "00000000-0000-4000-8000-000000000014";

// One fixed test number per screen size, so the three projects never share
// the one code a minute limit. They take the code 123456.
const NATIONAL: Record<string, string> = {
  phone: "123456731",
  tablet: "123456732",
  laptop: "123456733",
};

function systemClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
    process.env.SUPABASE_SECRET_KEY ?? "",
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}

/**
 * Makes a fixed test number new again: its sign in is deleted, and the
 * person an earlier run made gives up the phone and leaves the seed club.
 */
async function freeNumber(national: string): Promise<void> {
  const system = systemClient();
  const phone = `+60${national}`;
  const users = await system.auth.admin.listUsers({ perPage: 1000 });
  const user = users.data.users.find((row) => row.phone === phone.slice(1));
  if (user !== undefined) {
    await system.auth.admin.deleteUser(user.id);
  }
  const people = await system.from("people").select("id").eq("phone", phone);
  const ids = (people.data ?? []).map((row: { id: string }) => row.id);
  if (ids.length > 0) {
    await system
      .from("club_members")
      .delete()
      .eq("club_id", SEED_CLUB_ID)
      .in("person_id", ids);
    await system.from("people").update({ phone: null }).in("id", ids);
  }
}

/** Sends a code, waiting out the one code a minute limit of an earlier run. */
async function requestCode(page: Page, national: string): Promise<void> {
  await page.getByLabel(signIn.phone.label).fill(national);
  await page.getByRole("button", { name: signIn.send }).click();
  const codeStep = page.getByRole("heading", { name: signIn.code.title });
  const waitMessage = page.getByText(/Too many tries/);
  await expect(codeStep.or(waitMessage)).toBeVisible({ timeout: 30_000 });
  if (await codeStep.isVisible()) {
    return;
  }
  await page.waitForTimeout(61_000);
  await page.getByRole("button", { name: signIn.send }).click();
  await expect(codeStep).toBeVisible({ timeout: 30_000 });
}

test.describe("sign up", () => {
  test.describe.configure({ timeout: 150_000 });

  // The seed checks of spec 0002 count the seed club's members, so the person
  // this test made leaves the club again.
  test.afterEach(async ({}, testInfo) => {
    await freeNumber(NATIONAL[testInfo.project.name] ?? "123456734");
  });

  test("a new number signs up, makes a card and lands on next with the spot (AC-1, AC-4, AC-20)", async ({
    page,
  }, testInfo) => {
    const national = NATIONAL[testInfo.project.name] ?? "123456734";
    await freeNumber(national);
    const name = `E2E ${testInfo.project.name} ${Date.now() % 100_000}`;

    await page.goto("/sign-in?next=%2Fme&spot=3");
    await requestCode(page, national);
    await expect(
      page.getByRole("heading", { name: signIn.code.title }),
    ).toBeFocused();

    const code = page.getByLabel(signIn.code.label);
    await code.fill("000000");
    await expect(page.getByText(signIn.code.invalid)).toBeVisible();
    await expect(code).toHaveValue("");

    await code.fill("123456");
    const cardHeading = page.getByRole("heading", { name: card.title });
    await expect(cardHeading).toBeVisible({ timeout: 30_000 });
    await expect(cardHeading).toBeFocused();

    await page.getByLabel(card.name.label).fill(name);
    await page.getByText(card.position.keeper, { exact: true }).click();
    await expect(
      page.getByRole("figure", { name: card.preview }),
    ).toContainText(name);
    await page.getByRole("button", { name: card.create }).click();

    await page.waitForURL(/\/me\?spot=3$/, { timeout: 30_000 });
    await expect(page.getByText(name).first()).toBeVisible();
  });
});

test.describe("the phone step", () => {
  test("a landline sends no code and names the problem (AC-3)", async ({
    page,
  }) => {
    const sent: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().includes("/sign-in")) {
        sent.push(request.url());
      }
    });
    await page.goto("/sign-in");

    await page.getByLabel(signIn.phone.label).fill("91234567");
    await page.getByRole("button", { name: signIn.send }).click();

    await expect(page.getByText(signIn.phone.invalid)).toBeVisible();
    await expect(
      page.getByRole("heading", { name: signIn.code.title }),
    ).toHaveCount(0);
    expect(sent).toEqual([]);
  });

  test("an unsafe next sends a signed in person home, not off the site", async ({
    browser,
  }) => {
    const context = await browser.newContext({ storageState: PLAYER_STATE });
    const page = await context.newPage();

    await page.goto("/sign-in?next=%2F%2Fevil.example");

    await expect(page).toHaveURL(/^http:\/\/localhost:\d+\/$/);
    await context.close();
  });

  test("a signed in person with a card goes straight to next (AC-2, AC-5)", async ({
    browser,
  }) => {
    const context = await browser.newContext({ storageState: PLAYER_STATE });
    const page = await context.newPage();

    await page.goto("/sign-in?next=%2Fme");

    await page.waitForURL(/\/me$/);
    await expect(page.getByRole("heading", { name: card.title })).toHaveCount(
      0,
    );
    await context.close();
  });
});

test.describe("admin pages (AC-14)", () => {
  test("a visitor is sent to sign in and back to the players list", async ({
    page,
  }) => {
    await page.goto("/admin/players");

    await expect(page).toHaveURL(/\/sign-in\?next=%2Fadmin%2Fplayers$/);
  });

  test("a player sees Owners only", async ({ browser }) => {
    const context = await browser.newContext({ storageState: PLAYER_STATE });
    const page = await context.newPage();

    await page.goto("/admin");

    await expect(
      page.getByRole("heading", { name: messages.support.noAccess.title }),
    ).toBeVisible();
    await context.close();
  });
});

test.describe("players list (AC-18)", () => {
  test.use({ storageState: OWNER_STATE });

  test("shows display names with the last 4 digits only, and finds by name and digits", async ({
    page,
  }) => {
    const main = page.getByRole("main");
    const last4 = (digits: string) => players.last4.replace("{digits}", digits);
    const search = async (text: string) => {
      await page.getByLabel(players.search.label).fill(text);
      await page.getByRole("button", { name: players.search.submit }).click();
      await expect(page).toHaveURL(new RegExp(`q=${text}`));
    };

    await page.goto("/admin/players");
    await expect(page.getByLabel(players.search.label)).toBeVisible();
    await expect(main).not.toContainText(/\d{9}/);

    // By name, not from the first page: people left by other tests can push
    // the seed player off it.
    await search("Player");
    await expect(
      main.getByText("Player", { exact: true }).first(),
    ).toBeVisible();
    await expect(main).toContainText(last4("6702"));
    await expect(main).not.toContainText("123456702");

    await search("6701");
    await expect(main).toContainText(last4("6701"));
    await expect(main).not.toContainText(last4("6702"));
  });

  test("the owner's own page has no Move control", async ({ page }) => {
    await page.goto("/admin/players?q=6701");
    await page.getByRole("link", { name: /Owner/ }).first().click();

    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(
      page.getByRole("button", { name: players.move.open }),
    ).toHaveCount(0);
  });
});
