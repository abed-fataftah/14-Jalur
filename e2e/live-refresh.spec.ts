import { expect, test, type Page, type Request } from "@playwright/test";
import messages from "../messages/en.json" with { type: "json" };
import { OWNER_STATE } from "./global-setup";
import {
  AFTER_SAVE,
  clearAll,
  fill,
  fullGame,
  openLive,
  query,
} from "./waitlist-kit";

// The live refresh on the owner game page (spec 0006, AC-11; spec 0011,
// AC-16). Every signal and every tab focus reads the page again. Each live
// hook used to start its own router.refresh() each time, and React shows no
// refreshed page while a newer refresh is still pending, so a steady stream
// of them kept the screen from ever changing. useLiveRefresh runs one
// refresh at a time per hook, and one more after it lands.
//
// A focus event is the hooks' own "read again now" trigger, so firing it on
// a timer stands in for a busy club's stream of signals.

const S = messages.cancellations.stop;
const FOCUS_EVERY_MS = 300;
// The owner game page listens on two channels: the game and the club's
// payments (owner pages have no bell). Each hook has one refresh pending;
// the one before it may still be closing its stream, since React paints an
// RSC response before its last bytes arrive. So two per hook at most. The
// old code reached 8 to 12 here, one new request per focus per hook.
const LIVE_HOOKS = 2;
const MOST_IN_FLIGHT = LIVE_HOOKS * 2;

test.afterEach(clearAll);
test.use({ storageState: OWNER_STATE });

/** A game that kicked off 30 minutes ago, so the owner may stop it. */
async function startedGame() {
  const game = await fullGame({ priceSen: 1500 });
  await query(
    `update public.games
        set starts_at = now() - interval '30 minutes', duration_minutes = 90
      where id = $1`,
    [game.id],
  );
  return game;
}

/** Fires a focus event on the tab every few hundred ms until the page goes. */
async function focusStream(tab: Page): Promise<void> {
  await tab.evaluate((every) => {
    window.setInterval(() => window.dispatchEvent(new Event("focus")), every);
  }, FOCUS_EVERY_MS);
}

/** A full read of the page again: an RSC request that is not a prefetch. */
function isRefresh(
  headers: Record<string, string>,
  gameId: string,
  url: string,
) {
  return (
    headers["rsc"] !== undefined &&
    headers["next-router-prefetch"] === undefined &&
    url.includes(`/admin/games/${gameId}`)
  );
}

test("a stop shows in the other window while refreshes keep coming (spec 0006 AC-11, spec 0011 AC-16)", async ({
  page,
}) => {
  const game = await startedGame();
  const watcher = await page.context().newPage();
  await openLive(watcher, `/admin/games/${game.id}`);
  await focusStream(watcher);

  await page.goto(`/admin/games/${game.id}`);
  await page.getByRole("button", { name: S.button }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel(S.price).fill("6");
  await sheet.getByRole("button", { name: S.confirm }).click();
  await expect(sheet).toBeHidden(AFTER_SAVE);

  // The stream never stops, so the banner can only show if a refresh
  // lands and paints while others keep being asked for.
  await expect(
    watcher.getByText(fill(S.banner, { price: "RM 6.00" })),
  ).toBeVisible(AFTER_SAVE);
});

test("a stream of focus reads never has more refreshes in flight than two per live hook (spec 0006 AC-11)", async ({
  page,
}) => {
  const game = await startedGame();
  await openLive(page, `/admin/games/${game.id}`);

  // Kept per request object: two reads of one address are two refreshes.
  const open = new Set<Request>();
  const seen = { started: 0, peak: 0 };
  page.on("request", (request) => {
    if (isRefresh(request.headers(), game.id, request.url())) {
      open.add(request);
      seen.started += 1;
      seen.peak = Math.max(seen.peak, open.size);
    }
  });
  page.on("requestfinished", (request) => open.delete(request));
  page.on("requestfailed", (request) => open.delete(request));

  await focusStream(page);
  // Several rounds of refreshes, each started while focus events kept coming.
  await expect.poll(() => seen.started, AFTER_SAVE).toBeGreaterThanOrEqual(12);

  expect(seen.peak).toBeLessThanOrEqual(MOST_IN_FLIGHT);
});
