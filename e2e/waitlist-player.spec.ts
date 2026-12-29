import { expect, test, type Page } from "@playwright/test";
import messages from "../messages/en.json" with { type: "json" };
import {
  AFTER_SAVE,
  SEED_CLUB_ID,
  clearAll,
  expectSound,
  fill,
  freeSpot,
  fullGame,
  openLive,
  placesOf,
  player,
  query,
  savedQueue,
  slotOf,
} from "./waitlist-kit";

// Spec 0010, the waitlist as a player sees it, at the three sizes of
// playwright.config.ts. The queue rules themselves are tested in
// tests/db/waitlist-*.test.ts; here the screen, the gestures and the live
// updates are.

const { errors, game: words, spot, status, waitlist } = messages;

test.describe.configure({ timeout: 90_000 });
test.afterEach(clearAll);

function panel(page: Page) {
  return page.getByTestId("waitlist-panel");
}

/** The offer shows once for phones and once for laptops; one is visible. */
function offerPanel(page: Page) {
  return page.getByTestId("offer-panel").filter({ visible: true });
}

function yourCard(page: Page) {
  return page.getByTestId("your-card").filter({ visible: true }).first();
}

function heldSpot(page: Page) {
  return page.getByRole("button", { name: spot.forYouLabelAny });
}

function yourNumber(page: Page, rank: number) {
  return panel(page).getByText(fill(waitlist.yourNumber, { rank }));
}

/** What the page says to a screen reader. */
function announced(page: Page) {
  return page.getByTestId("booking-live");
}

test("joins, sees their name and number, leaves and can join again (AC-1, AC-2, AC-27)", async ({
  browser,
  baseURL,
}) => {
  const game = await fullGame();
  const me = await player(browser, baseURL, "join");
  const { page } = me;
  await openLive(page, `/g/${game.id}`);

  await panel(page).getByRole("button", { name: waitlist.join }).click();
  await expect(yourNumber(page, 1)).toBeVisible(AFTER_SAVE);
  await expect(panel(page).getByRole("listitem")).toContainText([
    fill(waitlist.you, { name: me.name }),
  ]);
  await expect(announced(page)).toHaveText(waitlist.joined);
  expect(await savedQueue(game)).toEqual([me.name]);
  await expectSound(page);

  await panel(page).getByRole("button", { name: waitlist.leave }).click();
  await expect(yourNumber(page, 1)).toBeHidden(AFTER_SAVE);
  await expect(
    panel(page).getByRole("button", { name: waitlist.join }),
  ).toBeVisible();
  expect(await placesOf(game, me.personId)).toEqual(["left"]);

  await panel(page).getByRole("button", { name: waitlist.join }).click();
  await expect(yourNumber(page, 1)).toBeVisible(AFTER_SAVE);
});

test("joins by dragging their card onto the panel, which the page scrolls to (AC-27, AC-28)", async ({
  browser,
  baseURL,
}) => {
  const game = await fullGame();
  const me = await player(browser, baseURL, "drag");
  const { page } = me;
  await openLive(page, `/g/${game.id}`);
  const height = page.viewportSize()?.height ?? 0;
  await yourCard(page).scrollIntoViewIfNeeded();
  const card = await yourCard(page).boundingBox();
  if (card === null) {
    throw new Error("your card is not on the screen");
  }

  // Held by its middle, so the card's centre is where the pointer is.
  const x = card.x + card.width / 2;
  const y = card.y + card.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 20, y + 20, { steps: 5 });
  // Hold it at the bottom edge until the panel has come up, then over it
  // until the page says it is aimed there.
  await expect
    .poll(async () => {
      const box = await panel(page).boundingBox();
      if (box !== null && box.y + 40 < height - 20) {
        await page.mouse.move(box.x + box.width / 2, box.y + 30, { steps: 4 });
      } else {
        await page.mouse.move(x, height - 6);
      }
      return announced(page).innerText();
    }, AFTER_SAVE)
    .toContain(waitlist.title);
  await page.mouse.up();

  await expect(yourNumber(page, 1)).toBeVisible(AFTER_SAVE);
  expect(await savedQueue(game)).toEqual([me.name]);
});

test("joins, then takes the held spot, with the keyboard only (AC-28)", async ({
  browser,
  baseURL,
}) => {
  const game = await fullGame();
  const me = await player(browser, baseURL, "keys");
  const { page } = me;
  await openLive(page, `/g/${game.id}`);

  // No spot is free, so the waitlist is the only place to put the card.
  await yourCard(page).focus();
  await page.keyboard.press("Space");
  await expect(announced(page)).toHaveText(
    `${words.pickedUp} ${waitlist.title}`,
  );
  await page.keyboard.press("Space");
  await expect(yourNumber(page, 1)).toBeVisible(AFTER_SAVE);

  await freeSpot(game, 4);
  const take = offerPanel(page).getByRole("button", {
    name: waitlist.offer.take,
  });
  await expect(take).toBeVisible(AFTER_SAVE);
  await take.focus();
  await page.keyboard.press("Enter");

  await expect.poll(() => slotOf(game, me.personId), AFTER_SAVE).toBe(4);
});

test("an offer arrives without a reload; Take the spot books it, and others only see it is held (AC-4, AC-5, AC-16, AC-27)", async ({
  browser,
  baseURL,
}) => {
  const game = await fullGame();
  const me = await player(browser, baseURL, "taker");
  const other = await player(browser, baseURL, "watcher");
  await me.join(game);
  await other.join(game);
  await openLive(me.page, `/g/${game.id}`);
  await openLive(other.page, `/g/${game.id}`);
  await expect(yourNumber(other.page, 2)).toBeVisible();

  await freeSpot(game, 4);

  await expect(
    offerPanel(me.page).getByRole("heading", { name: waitlist.offer.title }),
  ).toBeVisible(AFTER_SAVE);
  await expect(offerPanel(me.page)).toContainText(
    fill(waitlist.offer.spotAny, { slot: 4 }),
  );
  await expect(offerPanel(me.page)).toContainText(/Until .+ · .+ left/);
  await expect(announced(me.page)).toContainText(
    `${waitlist.offer.title}: spot 4`,
  );
  await expect(heldSpot(me.page)).toBeVisible();
  await expectSound(me.page);

  // The other player: held, no name with it, not a spot left, not bookable.
  const held = other.page.getByRole("img", { name: spot.offeredLabel });
  await expect(held).toBeVisible(AFTER_SAVE);
  await expect(held).not.toContainText(me.name);
  await expect(offerPanel(other.page)).toHaveCount(0);
  await expect(
    other.page.getByRole("button", { name: spot.openLabelAny }),
  ).toHaveCount(0);
  await expect(
    other.page.getByRole("definition").getByText(words.full, { exact: true }),
  ).toBeVisible();

  // The games list says so for each of them.
  await me.page.goto("/");
  await other.page.goto("/");
  const card = (page: Page) =>
    page.getByRole("link").filter({ hasText: game.name });
  await expect(card(me.page)).toContainText(status.offered);
  await expect(card(other.page)).toContainText(status.waiting);

  await openLive(me.page, `/g/${game.id}`);
  await offerPanel(me.page)
    .getByRole("button", { name: waitlist.offer.take })
    .click();
  await expect(
    me.page
      .getByText(words.youreIn, { exact: true })
      .filter({ visible: true })
      .first(),
  ).toBeVisible(AFTER_SAVE);
  await expect(offerPanel(me.page)).toHaveCount(0);
  expect(await slotOf(game, me.personId)).toBe(4);
  expect(await placesOf(game, me.personId)).toEqual(["booked"]);
});

test("a tap on the glowing spot takes it (AC-27)", async ({
  browser,
  baseURL,
}) => {
  const game = await fullGame();
  const me = await player(browser, baseURL, "tapper");
  await me.join(game);
  await freeSpot(game, 6);
  await openLive(me.page, `/g/${game.id}`);

  await heldSpot(me.page).click();

  await expect.poll(() => slotOf(game, me.personId), AFTER_SAVE).toBe(6);
  await expect(heldSpot(me.page)).toHaveCount(0);
});

test("a card dropped on the glowing spot takes it (AC-27)", async ({
  browser,
  baseURL,
}) => {
  const game = await fullGame();
  const me = await player(browser, baseURL, "dropper");
  const { page } = me;
  await me.join(game);
  await freeSpot(game, 11);
  await openLive(page, `/g/${game.id}`);

  // The held spot is the only one the card can go to.
  await yourCard(page).focus();
  await page.keyboard.press("Space");
  await expect(announced(page)).toContainText("Spot 11");
  await page.keyboard.press("Space");

  await expect.poll(() => slotOf(game, me.personId), AFTER_SAVE).toBe(11);
});

test("No thanks passes the spot to the next player at once (AC-8, AC-27)", async ({
  browser,
  baseURL,
}) => {
  const game = await fullGame({ priceSen: 1500 });
  const me = await player(browser, baseURL, "passer");
  const next = await player(browser, baseURL, "passNext");
  await me.join(game);
  await next.join(game);
  await openLive(me.page, `/g/${game.id}`);
  await openLive(next.page, `/g/${game.id}`);
  await freeSpot(game, 9);
  await expect(offerPanel(me.page)).toContainText(/Spot 9 · RM\s?15/, {
    ...AFTER_SAVE,
  });

  await offerPanel(me.page)
    .getByRole("button", { name: waitlist.offer.pass })
    .click();

  await expect(offerPanel(me.page)).toHaveCount(0, AFTER_SAVE);
  await expect(yourNumber(me.page, 1)).toBeHidden();
  await expect(offerPanel(next.page)).toBeVisible(AFTER_SAVE);
  expect(await placesOf(game, me.personId)).toEqual(["passed"]);
  // They can join again: the only free spot is held for someone else.
  await expect(
    panel(me.page).getByRole("button", { name: waitlist.join }),
  ).toBeVisible();
});

test("a visitor sees only the count, and joins once after signing in (AC-3, AC-27)", async ({
  page,
  browser,
  baseURL,
}) => {
  const game = await fullGame();
  const waiting = await player(browser, baseURL, "ahead");
  await waiting.join(game);
  await openLive(page, `/g/${game.id}`);
  await expect(panel(page)).toContainText("1 waiting");
  await expect(page.getByText(waiting.name)).toHaveCount(0);

  await panel(page).getByRole("button", { name: waitlist.join }).click();
  await expect(page).toHaveURL(/\/sign-in\?/, AFTER_SAVE);
  const next = new URL(page.url()).searchParams.get("next");
  expect(next).toBe(`/g/${game.id}?wait=1`);

  // Sign in itself is tested in sign-in.spec.ts: this is the way back.
  const me = await player(browser, baseURL, "visitor");
  await me.page.goto(next ?? "");
  await expect(yourNumber(me.page, 2)).toBeVisible(AFTER_SAVE);
  await expect(me.page).toHaveURL(new RegExp(`/g/${game.id}$`));
  await me.page.reload();
  await expect(yourNumber(me.page, 2)).toBeVisible();
  expect(await placesOf(game, me.personId)).toEqual(["waiting"]);
});

test("back from sign in to a free spot, the page says so and does not join (AC-3)", async ({
  browser,
  baseURL,
}) => {
  const game = await fullGame({ free: [2] });
  const me = await player(browser, baseURL, "late");

  await me.page.goto(`/g/${game.id}?wait=1`);

  await expect(me.page.getByText(errors.spot_free).first()).toBeVisible(
    AFTER_SAVE,
  );
  await expect(me.page).toHaveURL(new RegExp(`/g/${game.id}$`));
  expect(await placesOf(game, me.personId)).toEqual([]);
});

test("a player with an old unpaid game is told to pay, and can't join (AC-27)", async ({
  browser,
  baseURL,
}) => {
  const game = await fullGame();
  const me = await player(browser, baseURL, "oldDebt");
  await oweOldGame(me.personId);
  await openLive(me.page, `/g/${game.id}`);

  await expect(panel(me.page)).toContainText(
    /Pay RM\s?15(\.00)? to book again/,
  );
  await expect(
    panel(me.page).getByRole("link", { name: waitlist.blocked.pay }),
  ).toHaveAttribute("href", "/pay");
  await expect(
    me.page.getByRole("button", { name: waitlist.join }),
  ).toHaveCount(0);
  await expectSound(me.page);
});

test("a blocked member is sent to the club, and can't join (AC-27)", async ({
  browser,
  baseURL,
}) => {
  const game = await fullGame();
  const me = await player(browser, baseURL, "blocked");
  await query(
    "update public.club_members set status = 'blocked' where club_id = $1 and person_id = $2",
    [SEED_CLUB_ID, me.personId],
  );
  await openLive(me.page, `/g/${game.id}`);

  await expect(panel(me.page)).toContainText(waitlist.blocked.member_blocked);
  await expect(
    me.page.getByRole("button", { name: waitlist.join }),
  ).toHaveCount(0);
});

/** Leaves the person owing RM 15 for a game a month ago. Once: they keep it. */
async function oweOldGame(personId: string): Promise<void> {
  const [{ blocked } = { blocked: false }] = await query<{ blocked: boolean }>(
    "select app.is_pay_blocked($1, $2) as blocked",
    [SEED_CLUB_ID, personId],
  );
  if (blocked) {
    return;
  }
  const [booking] = await query<{ id: string }>(
    `with old_game as (
       insert into public.games (club_id, field_id, name, starts_at, players_per_side, formation,
                                 price_sen, player_limit)
       select $1, id, 'Waitlist test old game', now() - interval '30 days', 7, '2-3-1', 1500, 14
         from public.fields where club_id = $1 order by created_at limit 1
       returning id
     ), old_spot as (
       insert into public.spots (club_id, game_id, slot_no, role)
       select $1, id, 1, 'any' from old_game returning id, game_id
     )
     insert into public.bookings (club_id, game_id, spot_id, person_id)
     select $1, game_id, id, $2 from old_spot returning id`,
    [SEED_CLUB_ID, personId],
  );
  await query(
    "select app.add_charge(app.system_actor(), $1, $2, 'social', 'booking', 1500, $3)",
    [SEED_CLUB_ID, personId, booking?.id],
  );
}
