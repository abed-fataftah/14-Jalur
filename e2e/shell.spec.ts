import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import messages from "../messages/en.json" with { type: "json" };
import { OWNER_STATE, PLAYER_STATE } from "./global-setup";

// Spec 0003: AC-2 (dark theme), AC-3 (fonts), AC-5 (player shell), and the
// axe scan of "/" from AC-15. Runs at phone, tablet and laptop sizes.

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function isPhoneWidth(page: Page): Promise<boolean> {
  const size = page.viewportSize();
  return (size?.width ?? 0) < 768;
}

test("the home page sits in the dark theme with the app's own fonts", async ({
  page,
}) => {
  const fontHosts: string[] = [];
  page.on("request", (request) => {
    const host = new URL(request.url()).host;
    if (host === "fonts.googleapis.com" || host === "fonts.gstatic.com") {
      fontHosts.push(host);
    }
  });

  await page.goto("/");
  const html = page.locator("html");
  await expect(html).toHaveClass(/\bdark\b/);
  await expect(html).toHaveCSS("color-scheme", "dark");
  await expect(page.locator("body")).toHaveCSS(
    "background-color",
    "rgb(10, 12, 16)",
  );

  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveCSS("font-style", "normal");
  const family = await heading.evaluate(
    (element) => getComputedStyle(element).fontFamily,
  );
  expect(family).toMatch(/Big Shoulders/);
  await expect(page.locator("body")).toHaveCSS("font-family", /Figtree/);
  await expect(heading).toHaveCSS("font-variation-settings", '"opsz" 72');

  await page.evaluate(() => document.fonts.ready);
  expect(fontHosts).toEqual([]);
});

test("a visitor sees the player shell for this screen size", async ({
  page,
}) => {
  await page.goto("/");
  const phone = await isPhoneWidth(page);

  const header = page.getByRole("banner");
  const headerBox = await header.boundingBox();
  expect(headerBox?.height).toBe(phone ? 52 : 64);

  await expect(
    header.getByRole("link", { name: messages.shell.nav.signIn }),
  ).toBeVisible();

  const nav = page.getByRole("navigation", { name: messages.shell.nav.label });
  await expect(nav).toHaveCount(1);
  const games = nav.getByRole("link", {
    name: messages.shell.nav.games,
    exact: true,
  });
  const me = nav.getByRole("link", {
    name: messages.shell.nav.me,
    exact: true,
  });
  await expect(games).toHaveAttribute("aria-current", "page");
  await expect(me).not.toHaveAttribute("aria-current", "page");

  if (phone) {
    const navBox = await nav.boundingBox();
    expect(navBox?.height).toBe(60);
    const viewport = page.viewportSize();
    expect((navBox?.y ?? 0) + (navBox?.height ?? 0)).toBe(viewport?.height);
  } else {
    // From 768 the two links sit in the top bar and there is no bottom bar.
    await expect(header.getByRole("navigation")).toBeVisible();
  }
});

test("the logo is the club mark, named 14 Jalur, at its size for this screen", async ({
  page,
}) => {
  await page.goto("/");
  const phone = await isPhoneWidth(page);
  const logo = page
    .getByRole("banner")
    .getByRole("img", { name: messages.app.name, exact: true });
  await expect(logo).toBeVisible();
  await expect(logo).toHaveAttribute("src", /logo-mark\.png/);
  const box = await logo.boundingBox();
  expect([Math.round(box?.width ?? 0), Math.round(box?.height ?? 0)]).toEqual(
    phone ? [34, 31] : [40, 36],
  );
});

// Spec 0003, AC-5 and AC-6: a link is current only on its exact address.
// Since spec 0004, /me needs a signed in player and /admin a signed in owner.
for (const [path, current, other, state] of [
  ["/", messages.shell.nav.games, messages.shell.nav.me, undefined],
  ["/me", messages.shell.nav.me, messages.shell.nav.games, PLAYER_STATE],
  [
    "/admin",
    messages.shell.nav.games,
    messages.shell.owner.newGame,
    OWNER_STATE,
  ],
  [
    "/admin/games/new",
    messages.shell.owner.newGame,
    messages.shell.nav.games,
    OWNER_STATE,
  ],
] as const) {
  test(`on ${path} only the ${current} link is marked current`, async ({
    browser,
  }) => {
    const context = await browser.newContext(
      state === undefined ? {} : { storageState: state },
    );
    const page = await context.newPage();
    await page.goto(path);
    const nav = page.getByRole("navigation", {
      name: messages.shell.nav.label,
    });
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
    await expect(
      nav.getByRole("link", { name: current, exact: true }),
    ).toHaveAttribute("aria-current", "page");
    await expect(
      nav.getByRole("link", { name: other, exact: true }),
    ).not.toHaveAttribute("aria-current", "page");
  });
}

test("Tab reaches the skip link first and it moves past the top bar", async ({
  page,
}) => {
  await page.goto("/");
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: messages.shell.skip });
  await expect(skip).toBeFocused();
  await expect(skip).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.locator("main")).toBeFocused();
});

test("the home page passes the automatic accessibility scan", async ({
  page,
}) => {
  await page.goto("/");
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  expect(results.violations).toEqual([]);
});
