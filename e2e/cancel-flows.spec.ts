import { expect, test } from "@playwright/test";
import messages from "../messages/en.json" with { type: "json" };
import { OWNER_STATE } from "./global-setup";
import {
  AFTER_SAVE,
  SEED_CLUB_ID,
  clearAll,
  fill,
  fullGame,
  openLive,
  player,
  query,
} from "./waitlist-kit";

// Spec 0011 main paths at the three sizes: leaving free (AC-2, AC-3),
// dropping out late and seeing the debt (AC-4, AC-9), the owner cancelling
// a game (AC-15) and a player's own record (AC-14). Each test makes its own
// game and people. Club settings are shared by the three sizes running at
// once, so no test changes them: the late words follow the seed club's rule.

const G = messages.game;
const O = messages.ownerGame;
const P = messages.payments;
const RC = messages.cancellations.record;
const SEED_OWNER_ID = "00000000-0000-4000-8000-0000000000a1";

test.afterEach(clearAll);

/** The Leave or I can't come button; the phone shows the short words. */
function leaveButton(
  page: import("@playwright/test").Page,
  long: string,
  short: string,
) {
  return page
    .getByRole("button", { name: new RegExp(`^(${long}|${short})$`, "u") })
    .and(page.locator(":visible"))
    .first();
}

/** A drawer (dialog) below 768 pixels, an alert dialog from 768 up. */
function confirmBox(page: import("@playwright/test").Page, name: string) {
  return page
    .getByRole("alertdialog", { name })
    .or(page.getByRole("dialog", { name }));
}

async function bookingOf(gameId: string, personId: string) {
  const [row] = await query<{
    id: string;
    status: string;
    late_drop_at: Date | null;
    live: string | null;
  }>(
    `select id, status, late_drop_at, app.live_charge_id(id) as live
       from public.bookings where game_id = $1 and person_id = $2
      order by created_at desc limit 1`,
    [gameId, personId],
  );
  return row;
}

test.describe("as a player", () => {
  test("books a paid game, sees until when leaving is free, and leaves free (AC-2, AC-3)", async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    const game = await fullGame({ priceSen: 1500, free: [3] });
    const leaver = await player(browser, baseURL, "leaver");
    const page = leaver.page;
    await openLive(page, `/g/${game.id}`);

    // Three days out: the cutoff is a day before kickoff.
    // The line is in the page twice, one copy per layout; check the one shown.
    await expect(
      page
        .getByText(/^Free to leave until /u)
        .and(page.locator(":visible"))
        .first(),
    ).toBeVisible();
    await page.getByRole("button", { name: G.book, exact: true }).click();
    const leave = leaveButton(page, G.leave, G.leaveShort);
    await expect(leave).toBeVisible(AFTER_SAVE);

    await leave.click();
    const box = confirmBox(page, G.leaveConfirmTitle);
    await expect(box.getByText(/^You can leave free until /u)).toBeVisible();
    await box.getByRole("button", { name: G.leaveConfirm }).click();

    await expect(
      page.getByRole("button", { name: G.book, exact: true }),
    ).toBeVisible(AFTER_SAVE);
    const booking = await bookingOf(game.id, leaver.personId);
    expect(booking?.status).toBe("cancelled");
    expect(booking?.late_drop_at).toBeNull();
    expect(booking?.live).toBeNull();
  });

  test("after the free time, I can't come says what is owed and drops out late (AC-4, AC-9)", async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    const game = await fullGame({ priceSen: 1500, free: [3] });
    const [club] = await query<{
      late_rule: keyof typeof G.lateOwes;
      late_part_percent: number;
    }>("select late_rule, late_part_percent from public.clubs where id = $1", [
      SEED_CLUB_ID,
    ]);
    const rule = club?.late_rule ?? "free_if_refilled";
    const percent = club?.late_part_percent ?? 50;
    // Under "part": the percent of RM 15, to the nearest 10 sen (AC-5).
    const owedSen =
      rule === "part"
        ? Math.min(1500, Math.max(10, Math.round((1500 * percent) / 1000) * 10))
        : 1500;
    const owes = fill(G.lateOwes[rule], {
      amount: `RM ${(owedSen / 100).toFixed(2)}`,
      percent,
    });
    const dropper = await player(browser, baseURL, "lateLeaver");
    const page = dropper.page;
    await openLive(page, `/g/${game.id}`);
    await page.getByRole("button", { name: G.book, exact: true }).click();
    await expect(leaveButton(page, G.leave, G.leaveShort)).toBeVisible(
      AFTER_SAVE,
    );
    // Time passes: the free leaving time ends.
    await query(
      `update public.bookings set free_until = now() - interval '1 minute'
        where game_id = $1 and person_id = $2 and status = 'active'`,
      [game.id, dropper.personId],
    );
    await page.reload();

    await leaveButton(page, G.cantCome, G.cantComeShort).click();
    const box = confirmBox(page, G.lateTitle);
    await expect(box.getByText(owes)).toBeVisible();
    await box.getByRole("button", { name: G.lateConfirm }).click();

    await expect(page.getByText(P.spot.droppedLate)).toBeVisible(AFTER_SAVE);
    const booking = await bookingOf(game.id, dropper.personId);
    expect(booking?.status).toBe("cancelled");
    expect(booking?.late_drop_at).not.toBeNull();
    expect(booking?.live).not.toBeNull();
  });

  test("sees their own no show on their record, and that it stops nothing (AC-14)", async ({
    browser,
    baseURL,
  }) => {
    const game = await fullGame({ free: [3] });
    const me = await player(browser, baseURL, "recordMe");
    await query(
      "update public.games set starts_at = now() - interval '2 days' where id = $1",
      [game.id],
    );
    await query(
      `insert into public.bookings (club_id, game_id, spot_id, person_id, no_show_at, no_show_by_person_id)
       select $1, $2, s.id, $3, now(), $4
         from public.spots s where s.game_id = $2 and s.slot_no = 3`,
      [SEED_CLUB_ID, game.id, me.personId, SEED_OWNER_ID],
    );

    await me.page.goto("/me");

    await expect(
      me.page.getByRole("heading", { name: RC.title, exact: true }),
    ).toBeVisible();
    await expect(me.page.getByText(RC.introMe)).toBeVisible();
    const counts = fill(RC.count, { recent: 1, all: 1 });
    await expect(
      me.page.getByRole("region", {
        name: `${RC.list.no_shows} ${counts}`,
        exact: true,
      }),
    ).toBeVisible();
    // A player sees only their no shows and late drops.
    await expect(
      me.page.getByRole("region", {
        name: new RegExp(`^${RC.list.late_payments} `, "u"),
      }),
    ).toHaveCount(0);
    await expect(
      me.page.getByRole("region", {
        name: new RegExp(`^${RC.list.played} `, "u"),
      }),
    ).toHaveCount(0);
  });
});

test.describe("as the owner", () => {
  test.use({ storageState: OWNER_STATE });

  test("cancels a game and the Payments section says so (AC-15)", async ({
    page,
  }) => {
    const game = await fullGame({ priceSen: 1500 });
    await page.goto(`/admin/games/${game.id}`);

    await page.getByRole("button", { name: O.cancel.open }).click();
    const box = confirmBox(page, O.cancel.title);
    await box.getByRole("button", { name: O.cancel.confirm }).click();

    await expect(page.getByText(O.cancelledBanner).first()).toBeVisible(
      AFTER_SAVE,
    );
    await expect(page.getByText(P.board.cancelledHelp)).toBeVisible();
    const [row] = await query<{ status: string; live: string }>(
      `select g.status,
              (select count(*) from public.bookings b
                where b.game_id = g.id and app.live_charge_id(b.id) is not null)::text as live
         from public.games g where g.id = $1`,
      [game.id],
    );
    expect(row).toEqual({ status: "cancelled", live: "0" });
  });
});
