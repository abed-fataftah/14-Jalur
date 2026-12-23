import { expect, test, type Page } from "@playwright/test";
import { PLAYER_STATE } from "./global-setup";

// Spec 0003 sweep: AC-15 (hit areas, keyboard, focus ring, sticky bars, 320
// reflow) and AC-16 (reduced motion). The axe scans of every route are in
// shell.spec.ts, support.spec.ts and gallery.spec.ts.

const ROUTES = ["/", "/me", "/sign-in", "/admin", "/no-such-page", "/dev/ui"];
const FOCUS_YELLOW = "rgb(244, 201, 66)";

async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready);
}

for (const route of ROUTES) {
  test(`${route}: every button, link and spot is at least 44 by 44`, async ({
    page,
  }) => {
    await page.goto(route);
    await settle(page);
    const small = await page
      .locator("a, button, [role=tab]")
      .evaluateAll((elements) =>
        elements.flatMap((element) => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          const shown =
            rect.width > 1 &&
            rect.height > 1 &&
            style.visibility !== "hidden" &&
            !element.closest("[aria-hidden=true]") &&
            // The Next.js dev tools live in a shadow root; they are not the app.
            element.getRootNode() === document &&
            // A visually hidden element (the skip link before it is focused).
            style.clipPath !== "inset(50%)";
          if (!shown || (rect.width >= 43.5 && rect.height >= 43.5)) {
            return [];
          }
          const name =
            element.getAttribute("aria-label") ?? element.textContent ?? "";
          return [
            `${name.trim().slice(0, 40)} ${Math.round(rect.width)}x${Math.round(rect.height)}`,
          ];
        }),
      );
    expect(small).toEqual([]);
  });

  test(`${route}: nothing scrolls sideways at 320 wide`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(route);
    await settle(page);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
}

// /admin is checked as a signed in player, who gets the owners only screen.
for (const route of ["/", "/admin", "/no-such-page"]) {
  test(`${route}: Tab reaches every control with the yellow ring, never under a sticky bar`, async ({
    browser,
  }) => {
    const context = await browser.newContext(
      route === "/admin" ? { storageState: PLAYER_STATE } : {},
    );
    const page = await context.newPage();
    await page.goto(route);
    await settle(page);
    // A support screen moves focus to its title once the page is live. Wait
    // for that, so it never lands between two Tab presses and reads as a
    // control (a title focused by script has no ring, by design).
    const scriptFocusedTitle = page.locator('h1[tabindex="-1"]');
    if ((await scriptFocusedTitle.count()) > 0) {
      await expect(scriptFocusedTitle).toBeFocused();
    }
    const seen = new Set<string>();
    for (let step = 0; step < 40; step += 1) {
      await page.keyboard.press("Tab");
      const info = await page.evaluate(() => {
        const element = document.activeElement;
        if (!(element instanceof HTMLElement) || element === document.body) {
          return undefined;
        }
        if (element.tagName === "NEXTJS-PORTAL") {
          return { key: "devtools", shadow: "", covered: false, skip: true };
        }
        const rect = element.getBoundingClientRect();
        const header = document.querySelector("header");
        const tabs = document.querySelector(
          'nav.fixed, nav[class*="bottom-0"]',
        );
        const headerBottom = header?.getBoundingClientRect().bottom ?? 0;
        const tabsTop =
          tabs && getComputedStyle(tabs).display !== "none"
            ? tabs.getBoundingClientRect().top
            : window.innerHeight;
        const inBars =
          (header?.contains(element) ?? false) ||
          (tabs?.contains(element) ?? false);
        return {
          key: `${element.tagName}:${element.getAttribute("href") ?? ""}:${element.textContent?.trim().slice(0, 30)}`,
          shadow: getComputedStyle(element).boxShadow,
          skip: false,
          covered:
            !inBars &&
            element.getAttribute("href") !== "#main" &&
            (rect.top < headerBottom - 1 || rect.bottom > tabsTop + 1),
        };
      });
      // Focus passes the page body (and the dev tools) on its way round.
      if (info === undefined || info.skip) {
        continue;
      }
      if (seen.has(info.key)) {
        break;
      }
      seen.add(info.key);
      expect(info.shadow, info.key).toContain(FOCUS_YELLOW);
      expect(info.covered, info.key).toBe(false);
    }
    expect(seen.size).toBeGreaterThan(2);
  });
}

test.describe("with reduced motion asked for", () => {
  test.use({ reducedMotion: "reduce" });

  test("every duration token is 0ms and nothing runs over 150ms", async ({
    page,
  }) => {
    await page.goto("/dev/ui");
    await settle(page);
    const tokens = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return [
        "--dur-fast-1",
        "--dur-fast-2",
        "--dur-mod-1",
        "--dur-mod-2",
        "--dur-slow-1",
        "--dur-slow-2",
      ].map((name) => style.getPropertyValue(name).trim());
    });
    // The browser may report a zero duration as "0s"; both mean none.
    expect(tokens.map((value) => parseFloat(value))).toEqual([
      0, 0, 0, 0, 0, 0,
    ]);

    const slow = await page.locator("body *").evaluateAll((elements) => {
      const toMs = (value: string) =>
        Math.max(
          ...value
            .split(",")
            .map((part) =>
              part.trim().endsWith("ms")
                ? parseFloat(part)
                : parseFloat(part) * 1000,
            ),
        );
      return elements.flatMap((element) => {
        // Playwright also reaches the dev tools shadow root; it is not the app.
        if (element.getRootNode() !== document) {
          return [];
        }
        const style = getComputedStyle(element);
        const longest = Math.max(
          toMs(style.transitionDuration),
          toMs(style.animationDuration),
        );
        return longest > 150
          ? [`${element.tagName}.${element.className}`.slice(0, 80)]
          : [];
      });
    });
    expect(slow).toEqual([]);

    // Nothing is left hidden: every gallery panel is on screen at full opacity.
    const panels = page.locator("main section");
    const count = await panels.count();
    for (let index = 0; index < count; index += 1) {
      await expect(panels.nth(index)).toBeVisible();
      await expect(panels.nth(index)).toHaveCSS("opacity", "1");
    }
  });
});
