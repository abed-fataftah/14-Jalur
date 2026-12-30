import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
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
  slotOf,
} from "./waitlist-kit";

// Spec 0011 screens that /check verify found broken, each pinned so the bug
// can't come back: the cutoff line on an empty game form (AC-1), a stop price
// saved from a stale window (AC-16), the money page for a helper with only
// the cash power (AC-22, AC-23), and the line after all 5 hand over offers
// (AC-25), and focus going back to the opener when a phone confirm drawer
// closes with Escape (AC-33). Each test makes its own game and people. Club settings are shared
// by the three sizes running at once, so no test changes them.

const F = messages.gameForm;
const S = messages.cancellations.stop;
const H = messages.cancellations.handOver;
const R = messages.payments.refund;
const G = messages.game;
const O = messages.ownerGame;
const SEED_OWNER_ID = "00000000-0000-4000-8000-0000000000a1";
// The kit loads .env.local on import, so the keys are set by now.
const system = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
  process.env.SUPABASE_SECRET_KEY ?? "",
  { auth: { persistSession: false, autoRefreshToken: false } },
);

test.afterEach(clearAll);

test.describe("owner screens", () => {
  test.use({ storageState: OWNER_STATE });

  test("the cutoff line waits for a date and start, then names the time (AC-1)", async ({
    page,
  }) => {
    await page.goto("/admin/games/new");
    const date = page.getByLabel(F.date);
    await expect(date).toBeVisible();
    const cutoffLine = page.getByText(/^That is /u);

    // Blank form: the browser reads the blank date and start as 1 Jan 2000,
    // and the line used to name a day from that.
    await expect(date).toHaveValue("");
    await expect(cutoffLine).toHaveCount(0);

    // A date alone is not enough either.
    const day = new Date(Date.now() + 10 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    await date.fill(day);
    await expect(cutoffLine).toHaveCount(0);

    // Date, 9 PM start and 12 hours: free leaving ends at 9 AM that day.
    await page.getByRole("combobox", { name: F.start }).click();
    await page.getByRole("option", { name: /^9:00\sPM$/u }).click();
    await page.getByLabel(F.cancelHours).fill("12");
    const words = new Date(`${day}T00:00:00Z`);
    const weekday = words.toLocaleDateString("en-GB", {
      weekday: "short",
      timeZone: "UTC",
    });
    const month = words.toLocaleDateString("en-GB", {
      month: "short",
      timeZone: "UTC",
    });
    await expect(cutoffLine).toHaveText(
      new RegExp(
        `^That is ${weekday} ${words.getUTCDate()} ${month}, 9:00\\sAM$`,
        "u",
      ),
    );
  });

  test("a stop price saved from a window opened before another save is refused (AC-16)", async ({
    page,
  }) => {
    const game = await fullGame({ priceSen: 1500 });
    await query(
      `update public.games
          set starts_at = now() - interval '30 minutes', duration_minutes = 90
        where id = $1`,
      [game.id],
    );
    const [before] = await query<{ version: number }>(
      "select version from public.games where id = $1",
      [game.id],
    );
    const second = await page.context().newPage();
    for (const tab of [page, second]) {
      await tab.goto(`/admin/games/${game.id}`);
      await tab.getByRole("button", { name: S.button }).click();
      await expect(tab.getByRole("dialog")).toBeVisible();
    }

    // The first window stops the game at RM 6.
    const first = page.getByRole("dialog");
    await first.getByLabel(S.price).fill("6");
    await first.getByRole("button", { name: S.confirm }).click();
    await expect(first).toBeHidden(AFTER_SAVE);

    // The second window's page refreshes behind its open sheet. The bug sent
    // the refreshed version, so wait for the refresh before saving.
    const banner = fill(S.banner, { price: "RM 6.00" });
    await expect(second.getByText(banner)).toBeAttached(AFTER_SAVE);
    const stale = second.getByRole("dialog");
    await stale.getByLabel(S.price).fill("5");
    await stale
      .getByRole("button", { name: /^(Stop game|Save price)$/u })
      .click();

    await expect(stale.getByRole("alert")).toHaveText(
      messages.errors.game_changed,
      AFTER_SAVE,
    );
    const [after] = await query<{
      version: number;
      stopped_price_sen: number;
    }>("select version, stopped_price_sen from public.games where id = $1", [
      game.id,
    ]);
    expect(after?.stopped_price_sen).toBe(600);
    expect(after?.version).toBe((before?.version ?? 0) + 1);
  });
});

test.describe("hand over offers", () => {
  test("a booked player who used all 5 offers is told so, with no Give button (AC-25)", async ({
    browser,
    baseURL,
  }) => {
    const game = await fullGame({ free: [3] });
    const offerer = await player(browser, baseURL, "offerer");
    const friend = await player(browser, baseURL, "offerFriend");
    const [booking] = await query<{ id: string }>(
      `insert into public.bookings (club_id, game_id, spot_id, person_id)
       select $1, $2, s.id, $3 from public.spots s where s.game_id = $2 and s.slot_no = 3
       returning id`,
      [SEED_CLUB_ID, game.id, offerer.personId],
    );
    // Five offers made and taken back, as five rounds of offer_spot and
    // withdraw_handover leave them. Written straight in, so the club's
    // shared hand over switch stays as it is.
    await query(
      `insert into public.spot_handovers
         (club_id, game_id, booking_id, from_person_id, to_person_id, status, ended_at)
       select $1, $2, $3, $4, $5, 'withdrawn', now() from generate_series(1, 5)`,
      [SEED_CLUB_ID, game.id, booking?.id, offerer.personId, friend.personId],
    );

    await openLive(offerer.page, `/g/${game.id}`);

    await expect(offerer.page.getByText(H.noOffersLeft)).toBeVisible();
    await expect(
      offerer.page.getByRole("button", { name: H.give }),
    ).toHaveCount(0);
  });

  test("a booked player with no offers made sees no used all line (AC-25)", async ({
    browser,
    baseURL,
  }) => {
    const game = await fullGame({ free: [3] });
    const offerer = await player(browser, baseURL, "offerFresh");
    await query(
      `insert into public.bookings (club_id, game_id, spot_id, person_id)
       select $1, $2, s.id, $3 from public.spots s where s.game_id = $2 and s.slot_no = 3`,
      [SEED_CLUB_ID, game.id, offerer.personId],
    );

    await openLive(offerer.page, `/g/${game.id}`);

    await expect(offerer.page.getByText(H.noOffersLeft)).toHaveCount(0);
  });
});

test.describe("a helper with only the cash power", () => {
  /** The member id behind a person in the seed club. */
  async function memberOf(personId: string): Promise<string> {
    const [row] = await query<{ id: string }>(
      "select id from public.club_members where club_id = $1 and person_id = $2",
      [SEED_CLUB_ID, personId],
    );
    return row?.id ?? "";
  }

  /** Makes them a helper with cash, or a plain player again. */
  async function setCashHelper(personId: string, on: boolean): Promise<void> {
    const memberId = await memberOf(personId);
    await query(
      "update public.helper_powers set revoked_at = now() where member_id = $1 and revoked_at is null",
      [memberId],
    );
    await query("update public.club_members set role = $2 where id = $1", [
      memberId,
      on ? "helper" : "player",
    ]);
    if (on) {
      await query(
        `insert into public.helper_powers (club_id, member_id, power, granted_by_person_id)
         values ($1, $2, 'cash', $3)`,
        [SEED_CLUB_ID, memberId, SEED_OWNER_ID],
      );
    }
  }

  /** Money in from the payer, as the system records it. */
  async function paid(
    payerId: string,
    method: "cash" | "transfer",
    amountSen: number,
    receivedBy?: string,
  ): Promise<void> {
    const { error } = await system.schema("api").rpc("system_record_payment", {
      request_id: crypto.randomUUID(),
      club_id: SEED_CLUB_ID,
      payer_person_id: payerId,
      direction: "in",
      method,
      amount_sen: amountSen,
      received_by_person_id: receivedBy,
    });
    expect(error).toBeNull();
  }

  async function heldBy(personId: string): Promise<number> {
    const [row] = await query<{ held: string }>(
      "select app.cash_held($1, $2) as held",
      [SEED_CLUB_ID, personId],
    );
    return Number(row?.held ?? 0);
  }

  async function creditOf(personId: string): Promise<number> {
    const [row] = await query<{ credit_sen: string }>(
      "select credit_sen from app.balance($1, $2)",
      [SEED_CLUB_ID, personId],
    );
    return Number(row?.credit_sen ?? 0);
  }

  test("refunds cash on a player's money page, never more than they hold (AC-22, AC-23)", async ({
    browser,
    baseURL,
  }) => {
    const helper = await player(browser, baseURL, "cashHelper");
    const refundee = await player(browser, baseURL, "refundee");
    await setCashHelper(helper.personId, true);
    try {
      await refundsCash(helper, refundee);
    } finally {
      // Only this test makes them a helper, so only it puts them back.
      await setCashHelper(helper.personId, false);
    }
  });

  async function refundsCash(
    helper: Awaited<ReturnType<typeof player>>,
    refundee: Awaited<ReturnType<typeof player>>,
  ): Promise<void> {
    // The refundee paid RM 5 cash into the helper's hand and RM 10 by
    // transfer, so they could get back more than the helper holds.
    await paid(refundee.personId, "cash", 500, helper.personId);
    await paid(refundee.personId, "transfer", 1000);
    const held = await heldBy(helper.personId);
    const creditBefore = await creditOf(refundee.personId);
    expect(held).toBeGreaterThanOrEqual(500);
    expect(creditBefore).toBeGreaterThan(held);

    await helper.page.goto(
      `/admin/players/${await memberOf(refundee.personId)}/money`,
    );

    await expect(
      helper.page.getByText(messages.support.noAccess.title),
    ).toHaveCount(0);
    const refund = helper.page.getByRole("button", {
      name: R.button,
      exact: true,
    });
    await expect(refund).toBeVisible();
    // The pay screen needs payments, so its links stay hidden.
    await expect(
      helper.page.getByRole("link", { name: /Add receipt|^Pay$/u }),
    ).toHaveCount(0);

    // One sen more than they hold is refused.
    await refund.click();
    const dialog = helper.page.getByRole("dialog");
    await dialog.getByLabel(R.amount).fill(((held + 1) / 100).toFixed(2));
    await dialog.getByRole("button", { name: R.save }).click();
    await expect(dialog.getByRole("alert")).toHaveText(
      messages.errors.more_than_held,
      AFTER_SAVE,
    );
    expect(await heldBy(helper.personId)).toBe(held);

    // Everything they hold goes back.
    await dialog.getByLabel(R.amount).fill((held / 100).toFixed(2));
    await dialog.getByRole("button", { name: R.save }).click();
    await expect(dialog).toBeHidden(AFTER_SAVE);
    expect(await heldBy(helper.personId)).toBe(0);
    expect(await creditOf(refundee.personId)).toBe(creditBefore - held);
  }

  test("a member with no powers still gets Owners only (AC-22)", async ({
    browser,
    baseURL,
  }) => {
    const plain = await player(browser, baseURL, "noPowers");
    const refundee = await player(browser, baseURL, "moneyTarget");

    await plain.page.goto(
      `/admin/players/${await memberOf(refundee.personId)}/money`,
    );

    await expect(
      plain.page.getByText(messages.support.noAccess.title),
    ).toBeVisible();
    await expect(
      plain.page.getByRole("button", { name: R.button, exact: true }),
    ).toHaveCount(0);
  });
});

// AC-12: "Let off" on a no show who still owes. The button used to be named
// "Let {name} off", which splits the shown words "Let off" (WCAG 2.5.3), so a
// voice control user saying "Let off" could not reach it. Each test kicks a
// paid game off and marks Zz Seat 1 a no show through the owner's rule.
test.describe("let off (AC-12)", () => {
  test.use({ storageState: OWNER_STATE });

  const L = messages.payments.letOff;
  const NAME = "Zz Seat 1";

  /** A game kicked off half an hour ago, with Zz Seat 1 a charged no show. */
  async function noShowGame(stillOwes: boolean): Promise<{
    readonly gameId: string;
    readonly bookingId: string;
  }> {
    const game = await fullGame({ priceSen: 1500 });
    await query(
      "update public.games set starts_at = now() - interval '30 minutes' where id = $1",
      [game.id],
    );
    const [booking] = await query<{ id: string; person_id: string }>(
      `select b.id, b.person_id from public.bookings b
         join public.spots s on s.id = b.spot_id
        where b.game_id = $1 and s.slot_no = 1`,
      [game.id],
    );
    const bookingId = booking?.id ?? "";
    await query(
      "select app.add_charge(app.system_actor(), $1, $2, 'social', 'booking', 1500, $3)",
      [SEED_CLUB_ID, booking?.person_id, bookingId],
    );
    await query(
      "select app.mark_no_show(row('person', $1::uuid)::app.actor, gen_random_uuid(), $2, $3)",
      [SEED_OWNER_ID, bookingId, stillOwes],
    );
    return { gameId: game.id, bookingId };
  }

  async function chargeOf(bookingId: string): Promise<{
    readonly live: boolean;
    readonly letOffSen: number | undefined;
  }> {
    const [row] = await query<{ live: boolean; let_off_sen: number | null }>(
      `select app.live_charge_id(id) is not null as live, let_off_sen
         from public.bookings where id = $1`,
      [bookingId],
    );
    return {
      live: row?.live ?? false,
      letOffSen: row?.let_off_sen ?? undefined,
    };
  }

  test("the button's name starts with the words it shows, and lets the no show off with a reason", async ({
    page,
  }) => {
    const { gameId, bookingId } = await noShowGame(true);
    await page.goto(`/admin/games/${gameId}`);

    // Label in name: the spoken name holds "Let off" whole, then the person.
    const open = page.getByRole("button", {
      name: fill(L.label, { name: NAME }),
      exact: true,
    });
    await expect(open).toBeVisible();
    await expect(open).toHaveText(L.button);
    expect(fill(L.label, { name: NAME }).startsWith(L.button)).toBe(true);

    await open.click();
    const sheet = page.getByRole("dialog", {
      name: fill(L.title, { name: NAME }),
    });
    await expect(sheet).toBeVisible();

    // An empty reason is refused before anything is sent.
    await sheet.getByRole("button", { name: L.confirm, exact: true }).click();
    const reason = sheet.getByLabel(L.reason);
    await expect(sheet.getByRole("alert")).toHaveText(L.reasonRequired);
    await expect(reason).toHaveAttribute("aria-invalid", "true");
    await expect(reason).toHaveAccessibleDescription(
      `${L.reasonHelp} ${L.reasonRequired}`,
    );
    expect(await chargeOf(bookingId)).toEqual({
      live: true,
      letOffSen: undefined,
    });

    await reason.fill("Family emergency");
    await sheet.getByRole("button", { name: L.confirm, exact: true }).click();

    await expect(sheet).toBeHidden(AFTER_SAVE);
    await expect(open).toHaveCount(0, AFTER_SAVE);
    // Only Zz Seat 1 owed anything, so the one Let off chip is theirs.
    await expect(
      page
        .getByRole("region", { name: messages.payments.board.title })
        .getByText(messages.payments.board.letOffChip, { exact: true }),
    ).toBeVisible();
    expect(await chargeOf(bookingId)).toEqual({ live: false, letOffSen: 1500 });
  });

  test("a no show marked with Still owes off has nothing to let off", async ({
    page,
  }) => {
    const { gameId } = await noShowGame(false);
    await page.goto(`/admin/games/${gameId}`);

    await expect(
      page.getByRole("heading", { name: messages.payments.board.title }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: fill(L.label, { name: NAME }) }),
    ).toHaveCount(0);
  });
});

// AC-33: the confirm drawers on a phone used to leave focus on the page body
// after Escape, while the wide dialogs gave it back. Each size must give focus
// back to the button that opened the confirm, and start it on the safe choice.
test.describe("focus after a confirm closes with Escape (AC-33)", () => {
  test.describe("as the owner", () => {
    test.use({ storageState: OWNER_STATE });

    test("No show gives focus back to the row's No show button", async ({
      page,
    }) => {
      const game = await fullGame();
      // Kicked off half an hour ago, so the No show marks are offered.
      await query(
        "update public.games set starts_at = now() - interval '30 minutes' where id = $1",
        [game.id],
      );
      await page.goto(`/admin/games/${game.id}`);

      const mark = page.getByRole("button", {
        name: fill(O.list.noShowLabel, { name: "Zz Seat 1" }),
      });
      await mark.focus();
      await page.keyboard.press("Enter");
      // A drawer (dialog) below 768 pixels, an alert dialog from 768 up.
      const title = fill(O.noShow.title, { name: "Zz Seat 1" });
      const box = page
        .getByRole("alertdialog", { name: title })
        .or(page.getByRole("dialog", { name: title }));
      await expect(box.getByRole("button", { name: O.keep })).toBeFocused();

      await page.keyboard.press("Escape");

      await expect(box).toHaveCount(0);
      await expect(mark).toBeFocused();
      const marks = await query<{ count: string }>(
        "select count(*) from public.bookings where game_id = $1 and no_show_at is not null",
        [game.id],
      );
      expect(Number(marks[0]?.count)).toBe(0);
    });
  });

  test("I can't come gives focus back to the button that opened it", async ({
    browser,
    baseURL,
  }) => {
    // Starts in 2 hours, inside the 24 hour cutoff, and the half hour a late
    // booking gets to leave free is already over, so leaving is late.
    const game = await fullGame({ free: [3] });
    await query(
      "update public.games set starts_at = now() + interval '2 hours' where id = $1",
      [game.id],
    );
    const dropper = await player(browser, baseURL, "cantCome");
    await query(
      `insert into public.bookings (club_id, game_id, spot_id, person_id, free_until)
       select $1, $2, s.id, $3, now() - interval '1 minute'
         from public.spots s where s.game_id = $2 and s.slot_no = 3`,
      [SEED_CLUB_ID, game.id, dropper.personId],
    );
    const page = dropper.page;
    await openLive(page, `/g/${game.id}`);

    // The phone shows the short words, so the button is named by them there.
    const cantCome = page
      .getByRole("button", {
        name: new RegExp(`^(${G.cantCome}|${G.cantComeShort})$`, "u"),
      })
      .and(page.locator(":visible"))
      .first();
    await cantCome.focus();
    await page.keyboard.press("Enter");
    const box = page
      .getByRole("alertdialog", { name: G.lateTitle })
      .or(page.getByRole("dialog", { name: G.lateTitle }));
    await expect(
      box.getByRole("button", { name: G.leaveCancel }),
    ).toBeFocused();

    await page.keyboard.press("Escape");

    await expect(box).toHaveCount(0);
    await expect(cantCome).toBeFocused();
    expect(await slotOf(game, dropper.personId)).toBe(3);
  });
});
