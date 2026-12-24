import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import messages from "../messages/en.json" with { type: "json" };
import { PLAYER_STATE } from "./global-setup";

// Spec 0003: AC-6 (owner shell), AC-7 (support screens and the /admin gate),
// AC-8 (offline banner). Spec 0004 replaced the holding pages of AC-9 with
// sign in and Me. Runs at three sizes.

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const { support, shell, signIn } = messages;

function widthOf(page: Page): number {
  return page.viewportSize()?.width ?? 0;
}

async function expectNoIndex(page: Page) {
  await expect(page.locator('meta[name="robots"]').first()).toHaveAttribute(
    "content",
    /noindex/,
  );
}

test("an unknown address answers 404 with the not found screen", async ({
  page,
}) => {
  const response = await page.goto("/no-such-page");
  expect(response?.status()).toBe(404);
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveText(support.notFound.title);
  await expect(title).toBeFocused();
  await expect(page.getByText(support.notFound.body)).toBeVisible();
  await expect(
    page.getByRole("link", { name: support.seeAllGames }),
  ).toHaveAttribute("href", "/");
  await expectNoIndex(page);
});

// Spec 0004, AC-14: a visitor is sent to sign in and back.
test("a visitor on /admin is sent to sign in and back", async ({ page }) => {
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fadmin$/);
});

// A signed in player still gets "Owners only" inside the owner shell.
test.describe("as a player", () => {
  test.use({ storageState: PLAYER_STATE });

  for (const path of ["/admin", "/admin/games/new"]) {
    test(`a player on ${path} gets the owners only screen in the owner shell`, async ({
      page,
    }) => {
      const response = await page.goto(path);
      expect(response?.status()).toBe(200);
      const title = page.getByRole("heading", { level: 1 });
      await expect(title).toHaveText(support.noAccess.title);
      await expect(title).toBeFocused();
      await expect(
        page
          .getByRole("main")
          .getByRole("link", { name: support.noAccess.otherNumber }),
      ).toHaveAttribute("href", "/sign-in");
      await expectNoIndex(page);

      // The owner frame: the tag, View as player, and never the bottom tabs.
      const header = page.getByRole("banner");
      await expect(
        header.getByText(shell.owner.tag, { exact: true }),
      ).toBeVisible();
      if (widthOf(page) >= 1024) {
        // Under 1024 a signed in player finds it in the account menu.
        await expect(
          header.getByRole("link", { name: shell.owner.viewAsPlayer }),
        ).toHaveAttribute("href", "/");
      }
      await expect(
        page.getByRole("navigation", { name: shell.nav.label }),
      ).toHaveCount(1);
      const nav = page.getByRole("navigation", { name: shell.nav.label });
      const games = nav.getByRole("link", {
        name: shell.nav.games,
        exact: true,
      });
      const newGame = nav.getByRole("link", { name: shell.owner.newGame });
      await expect(games).toHaveAttribute("href", "/admin");
      await expect(newGame).toHaveAttribute("href", "/admin/games/new");
      await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);

      if (widthOf(page) >= 1024) {
        // The sidebar, 220 wide.
        const box = await nav.boundingBox();
        expect(Math.round(box?.width ?? 0)).toBe(220);
      } else {
        // Under 1024 the two links sit in the top bar.
        await expect(header.getByRole("navigation")).toBeVisible();
      }
    });
  }
});

test("the error screen offers Try again, which fetches the page again", async ({
  page,
}) => {
  await page.goto("/dev/ui/throw");
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveText(support.error.title);
  await expect(page.getByText(support.error.body)).toBeVisible();
  await expect(
    page.getByRole("link", { name: support.seeAllGames }),
  ).toBeVisible();
  await expectNoIndex(page);

  // Hold the refetch for a moment so the button's loading state can be seen.
  let refetched = false;
  await page.route("**/dev/ui/throw**", async (route) => {
    if (route.request().headers()["rsc"] !== undefined) {
      refetched = true;
      await new Promise((resolve) => setTimeout(resolve, 800));
    }
    await route.continue();
  });
  const retry = page.getByRole("button", { name: support.error.retry });
  await retry.click();
  await expect(retry).toHaveAttribute("aria-busy", "true");
  await expect(retry).not.toHaveAttribute("aria-busy", "true", {
    timeout: 10_000,
  });
  expect(refetched).toBe(true);
  // The page still fails, so the same screen stays.
  await expect(title).toHaveText(support.error.title);
});

test("the offline banner shows while the browser is offline", async ({
  page,
  context,
}) => {
  await page.goto("/");
  const banner = page.getByRole("status").filter({ hasText: shell.offline });
  await expect(banner).toHaveCount(0);
  await context.setOffline(true);
  await expect(page.getByText(shell.offline)).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText(shell.offline)).toBeHidden();
});

test("/sign-in opens in the player shell and is not indexed", async ({
  page,
}) => {
  const response = await page.goto("/sign-in");
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    signIn.titlePlain,
  );
  await expect(page.getByRole("banner")).toBeVisible();
  await expectNoIndex(page);
});

test("a visitor opening /me is sent to sign in and back", async ({ page }) => {
  await page.goto("/me");
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fme$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    signIn.titlePlain,
  );
});

test("the shell links and Sign in land on real pages", async ({ page }) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: shell.nav.label });
  await nav.getByRole("link", { name: shell.nav.me, exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fme$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    signIn.titlePlain,
  );
  await page.goto("/");

  await page
    .getByRole("banner")
    .getByRole("link", { name: shell.nav.signIn })
    .click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    signIn.titlePlain,
  );
});

// Spec 0003, AC-7: each support screen records its one event in the browser,
// and the error screen logs its line without the error message.
for (const [path, event, state] of [
  ["/no-such-page", "not_found_seen", undefined],
  ["/admin", "no_access_seen", PLAYER_STATE],
  ["/dev/ui/throw", "error_seen", undefined],
] as const) {
  test(`${path} records the ${event} event`, async ({ browser }) => {
    const context = await browser.newContext(
      state === undefined ? {} : { storageState: state },
    );
    const page = await context.newPage();
    const lines: string[] = [];
    page.on("console", (message) => lines.push(message.text()));
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect
      .poll(() => lines.filter((line) => line.includes(`"event":"${event}"`)))
      .not.toHaveLength(0);
  });
}

test("the error screen's log line leaves out the error message", async ({
  page,
}) => {
  const lines: string[] = [];
  page.on("console", (message) => lines.push(message.text()));
  await page.goto("/dev/ui/throw");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    support.error.title,
  );
  await expect
    .poll(() => lines.filter((line) => line.includes('"screen.error"')))
    .not.toHaveLength(0);
  const screenLines = lines.filter((line) => line.includes('"screen.error"'));
  for (const line of screenLines) {
    expect(line).not.toContain("Gallery sample error");
  }
});

for (const path of ["/me", "/sign-in", "/admin", "/no-such-page"]) {
  test(`${path} passes the automatic accessibility scan`, async ({ page }) => {
    await page.goto(path);
    const results = await new AxeBuilder({ page })
      .withTags(WCAG_TAGS)
      .analyze();
    expect(results.violations).toEqual([]);
  });
}
