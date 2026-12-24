import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator } from "@playwright/test";
import messages from "../messages/en.json" with { type: "json" };

// Spec 0003: AC-4 (component sizes) and AC-14 (the gallery behind its flag).
// These tests run with UI_GALLERY=on. The off case is a unit test.

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function size(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) {
    throw new Error("The element has no box: it is not on the page.");
  }
  return { width: Math.round(box.width), height: Math.round(box.height) };
}

test("the gallery is served, marked noindex and titled", async ({ page }) => {
  const response = await page.goto("/dev/ui");
  expect(response?.status()).toBe(200);
  await expect(
    page.getByRole("heading", { level: 1, name: messages.gallery.title }),
  ).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
    "content",
    /noindex/,
  );
});

test("the base components have the sizes in design.md", async ({ page }) => {
  await page.goto("/dev/ui");

  expect((await size(page.getByTestId("button-primary"))).height).toBe(48);
  expect((await size(page.getByTestId("input-default"))).height).toBe(48);
  expect(await size(page.getByTestId("otp-slot").first())).toEqual({
    width: 50,
    height: 56,
  });
  expect(await size(page.getByRole("switch"))).toEqual({
    width: 44,
    height: 26,
  });
  expect(
    (
      await size(
        page.getByTestId("badges").locator('[data-slot="badge"]').first(),
      )
    ).height,
  ).toBe(24);
  expect(
    (
      await size(
        page.getByTestId("progress").locator('[data-slot="progress-track"]'),
      )
    ).height,
  ).toBe(8);
  expect((await size(page.getByTestId("table-row").first())).height).toBe(64);
});

test("a status chip carries a word, not colour alone", async ({ page }) => {
  await page.goto("/dev/ui");
  const badges = page.getByTestId("badges");
  for (const word of Object.values(messages.status)) {
    await expect(badges.getByText(word, { exact: true })).toBeVisible();
  }
});

test("the alert dialog starts on the safe choice", async ({ page }) => {
  await page.goto("/dev/ui");
  await page
    .getByRole("region", { name: messages.gallery.sections.overlays })
    .getByRole("button", { name: messages.gallery.sample.leave, exact: true })
    .click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: messages.gallery.sample.stay }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("the gallery passes the automatic accessibility scan", async ({
  page,
}) => {
  await page.goto("/dev/ui");
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  expect(results.violations).toEqual([]);
});
