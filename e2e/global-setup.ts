import { mkdirSync } from "node:fs";
import { chromium, type FullConfig, type Page } from "@playwright/test";
import messages from "../messages/en.json" with { type: "json" };

// Signs in the seed owner and the seed player once per run, through the real
// sign in page, and saves their sessions for the tests that need them
// (spec 0004: /admin and /me no longer open for a visitor). The numbers are
// the local fixed test numbers of supabase/config.jsonc. Supabase allows one
// code per number a minute, so a run started less than a minute after the
// last one waits out the gap once.

export const OWNER_STATE = "e2e/.auth/owner.json";
export const PLAYER_STATE = "e2e/.auth/player.json";

const PEOPLE = [
  { national: "123456701", file: OWNER_STATE },
  { national: "123456702", file: PLAYER_STATE },
] as const;

const { signIn, card } = messages;

async function requestCode(page: Page, national: string): Promise<void> {
  await page.getByLabel(signIn.phone.label).fill(national);
  await page.getByRole("button", { name: signIn.send }).click();
  const codeStep = page.getByRole("heading", { name: signIn.code.title });
  const waitMessage = page.getByText(/Too many tries/);
  await Promise.race([
    codeStep.waitFor({ timeout: 30_000 }),
    waitMessage.waitFor({ timeout: 30_000 }),
  ]);
  if (await codeStep.isVisible()) {
    return;
  }
  // The last run asked for a code for this number under a minute ago.
  await page.waitForTimeout(61_000);
  await page.getByRole("button", { name: signIn.send }).click();
  await codeStep.waitFor({ timeout: 30_000 });
}

export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0]?.use.baseURL ?? "http://localhost:3000";
  mkdirSync("e2e/.auth", { recursive: true });
  const browser = await chromium.launch();

  for (const person of PEOPLE) {
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    await page.goto("/sign-in?next=%2Fme");
    await requestCode(page, person.national);
    await page.getByLabel(signIn.code.label).fill("123456");
    // The seed records have no sign in yet, so the first run takes them over
    // at step 3 with their names filled in.
    const cardStep = page.getByRole("heading", { name: card.title });
    await Promise.race([
      page.waitForURL("**/me", { timeout: 30_000 }),
      cardStep.waitFor({ timeout: 30_000 }),
    ]);
    if (await cardStep.isVisible()) {
      await page.getByRole("button", { name: card.create }).click();
      await page.waitForURL("**/me", { timeout: 30_000 });
    }
    await context.storageState({ path: person.file });
    await context.close();
  }

  await browser.close();
}
