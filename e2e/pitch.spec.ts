import { expect, test, type Locator, type Page } from "@playwright/test";

// Spec 0003: AC-10 (PlayerCard), AC-12 (Pitch), AC-13 (tilt). On the gallery.

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (!found) {
    throw new Error("The element has no box.");
  }
  return found;
}

function widthOf(page: Page): number {
  return page.viewportSize()?.width ?? 0;
}

test.beforeEach(async ({ page }) => {
  await page.goto("/dev/ui");
});

test("cards are named by player, position and state", async ({ page }) => {
  const gold = page.getByTestId("cards-gold");
  await expect(
    gold.getByRole("img", { name: "Danial FWD, Forward" }),
  ).toHaveCount(2);
  await expect(
    gold.getByRole("img", { name: "Danial Forward [N] games", exact: true }),
  ).toHaveCount(1);
  await expect(
    gold.getByRole("img", { name: "Aiman", exact: true }),
  ).toBeVisible();

  const states = page.getByTestId("states-gold");
  await expect(
    states.getByRole("img", { name: "Your card, Danial FWD, Forward" }),
  ).toBeVisible();
  await expect(
    states.getByRole("img", { name: "Danial FWD Saving, Forward" }),
  ).toBeVisible();
  await expect(
    states.getByRole("img", { name: "Danial FWD Not saved, Forward" }),
  ).toBeVisible();
  // The medium card also says it in words, so the state is not fade alone.
  await expect(states.getByText("Saving", { exact: true })).toBeVisible();
  await expect(states.getByText("Not saved", { exact: true })).toBeVisible();
});

test("cards have the three sizes in both skins", async ({ page }) => {
  for (const skin of ["gold", "kit"]) {
    const cards = page
      .getByTestId(`cards-${skin}`)
      .locator('[data-slot="player-card"]');
    const sizes = await Promise.all(
      [0, 1, 2].map(async (index) => {
        const found = await box(cards.nth(index));
        return [Math.round(found.width), Math.round(found.height)];
      }),
    );
    expect(sizes).toEqual([
      [170, 244],
      [62, 84],
      [52, 70],
    ]);
  }
});

test("the pitch is one ordered list in slot order inside a Pitch region", async ({
  page,
}) => {
  const pitch = page
    .getByTestId("pitch-tilted")
    .getByRole("region", { name: "Pitch" });
  const slotsIn = (list: Locator) =>
    list
      .locator(":scope > li[data-slot-no]")
      .evaluateAll((items) =>
        items.map((item) => Number((item as HTMLElement).dataset.slotNo)),
      );
  const slots = await slotsIn(pitch.locator("ol").first());
  expect(slots).toEqual(Array.from({ length: 14 }, (_, index) => index + 1));

  // Two places over the full pitch sit on the bench, in a row under it. They
  // carry their slot too, so a dragged card can drop there (spec 0006).
  const bench = pitch.getByRole("region", { name: "Bench" });
  await expect(bench.locator("li")).toHaveCount(2);
  expect(await slotsIn(bench.locator("ol"))).toEqual([15, 16]);
  const pitchBottom = await box(pitch.locator("ol").first());
  const benchTop = await box(bench);
  expect(benchTop.y).toBeGreaterThan(pitchBottom.y);
});

test("open spots name their position, and a closed spot is not a button", async ({
  page,
}) => {
  const tilted = page.getByTestId("pitch-tilted");
  const defender = tilted
    .getByRole("button", { name: "+ DEF, open Defender spot. Book it" })
    .first();
  await expect(defender).toHaveText("+ DEF");
  await expect(
    tilted.getByRole("button", { name: "+ ANY, open spot. Book it" }),
  ).toHaveText("+ ANY");
  await expect(tilted.getByText("Closed", { exact: true })).toBeVisible();
  await expect(tilted.getByRole("button", { name: /Closed/ })).toHaveCount(0);

  // Picking a spot makes it the target. Picking it again clears it.
  await defender.click();
  await expect(defender).toHaveAttribute("aria-pressed", "true");
  await defender.click();
  await expect(defender).toHaveAttribute("aria-pressed", "false");

  // An any spot game shows a plus only.
  const flat = page.getByTestId("pitch-flat");
  const anySpot = flat
    .getByRole("button", { name: "Open spot. Book it" })
    .first();
  await expect(anySpot).toHaveText("+");
});

test("an open spot is the size of the card it would hold", async ({ page }) => {
  const tilted = page.getByTestId("pitch-tilted");
  const spot = await box(
    tilted.getByRole("button", { name: /open .*spot\. Book it$/ }).first(),
  );
  const card = await box(
    tilted.locator('ol [data-slot="player-card"]').first(),
  );
  const ratio = (found: { width: number; height: number }) =>
    found.width / found.height;
  expect(ratio(spot)).toBeCloseTo(ratio(card), 1);
  expect(spot.width).toBeGreaterThanOrEqual(44);
  expect(spot.height).toBeGreaterThanOrEqual(44);
});

test("on the flat pitch each card is centred on its point, the nearer one on top", async ({
  page,
}) => {
  const flat = page.getByTestId("pitch-flat");
  const layer = flat.locator("ol").first();
  const area = await box(layer);
  const items = await layer.locator("> li").evaluateAll((list) =>
    list.map((item) => {
      const style = getComputedStyle(item);
      const rect = item.getBoundingClientRect();
      return {
        x: parseFloat(style.getPropertyValue("--x")),
        y: parseFloat(style.getPropertyValue("--y")),
        z: Number(style.zIndex),
        cx: rect.left + rect.width / 2,
        cy: rect.top + rect.height / 2,
      };
    }),
  );
  expect(items).toHaveLength(22);
  for (const item of items) {
    expect(item.cx).toBeCloseTo(area.x + (item.x / 100) * area.width, 0);
    expect(item.cy).toBeCloseTo(area.y + (item.y / 100) * area.height, 0);
  }
  const byY = [...items].sort((a, b) => a.y - b.y);
  for (let index = 1; index < byY.length; index += 1) {
    const [before, after] = [byY[index - 1], byY[index]];
    if (before && after && after.y > before.y) {
      expect(after.z).toBeGreaterThan(before.z);
    }
  }
});

test("the tilted pitch scales cards with depth from 1024, and is flat under it", async ({
  page,
}) => {
  const pitch = page.getByTestId("pitch-tilted");
  // The places on the pitch itself: the bench sits flat under it.
  const cards = pitch
    .locator("ol")
    .first()
    .locator(":scope > li[data-slot-no]");
  const scales = await cards.evaluateAll((list) =>
    list.map((item) => getComputedStyle(item).scale),
  );
  if (widthOf(page) >= 1024) {
    // Computed scale reads "x y" when both axes are set.
    const values = scales.map((value) => Number(value.split(" ")[0]));
    expect(Math.min(...values)).toBeGreaterThan(0.9);
    expect(Math.min(...values)).toBeLessThan(0.96);
    expect(Math.max(...values)).toBeGreaterThan(1.04);
    expect(Math.max(...values)).toBeLessThan(1.12);
  } else {
    expect(new Set(scales)).toEqual(new Set(["none"]));
    const card = await box(
      pitch.locator('ol [data-slot="player-card"]').first(),
    );
    expect([Math.round(card.width), Math.round(card.height)]).toEqual([52, 70]);
  }
});

test("the one team pitch in this feature is a still picture", async ({
  page,
}) => {
  const lineup = page.getByTestId("pitch-one-team");
  await expect(lineup.getByRole("button")).toHaveCount(0);
  await expect(
    lineup.getByRole("img", { name: "+ FWD, open Forward spot" }),
  ).toBeVisible();
  await expect(
    lineup.getByRole("img", { name: "Hafiz GK, Keeper" }),
  ).toBeVisible();
});
