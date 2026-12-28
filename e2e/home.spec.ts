import { expect, test } from "@playwright/test";
import messages from "../messages/en.json" with { type: "json" };

test("the home page shows the games list and fits the screen", async ({
  page,
}) => {
  await page.goto("/");

  await expect(
    page.getByRole("heading", { level: 1, name: messages.games.title }),
  ).toBeVisible();
  await expect(page.getByText(messages.games.intro)).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");

  // Nothing may stick out sideways at this size.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test("an unknown link shows the not found page", async ({ page }) => {
  const response = await page.goto("/no-such-page");
  expect(response?.status()).toBe(404);
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: messages.support.notFound.title,
    }),
  ).toBeVisible();
});
