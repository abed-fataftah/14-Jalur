import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newPerson, type Client } from "./accounts";
import {
  book,
  clubWithGame,
  clubWithOwner,
  databaseClient,
  newHelper,
  newOwnerGame,
  newPlayer,
} from "./activity";
import { charge, expectRefused, must, rid } from "./fixtures";
import {
  hushOtherClubs,
  moveKickoff,
  noticesOf,
  onlyNotice,
  rolledBack,
  setQuietNow,
  sweepAt,
} from "./notices";
import { sentProof } from "./payments";

// Spec 0009, the payment notices (AC-7 to AC-13), the once a day reminder
// and the owner's settings (AC-23). The chase runs at chosen club times
// inside transactions that are rolled back. Its games sit on fixed dates far
// ahead, so nothing here depends on the day the tests run.

const DAY = 86_400_000;
const db = databaseClient();

beforeAll(async () => {
  await db.connect();
});

afterAll(async () => {
  await db.end();
});

async function clubWithBooking() {
  const club = await clubWithGame();
  const player = await newPlayer(club.clubId);
  const { bookingId } = await book(player.client, club.gameId, 3);
  return { ...club, player, bookingId };
}

async function decide(
  owner: Client,
  proofId: string,
  how: { readonly approve: number } | { readonly reject: string },
): Promise<void> {
  const version = (
    await db.query<{ version: number }>(
      "select version from public.payment_proofs where id = $1",
      [proofId],
    )
  ).rows[0]?.version;
  const args = { request_id: rid(), proof_id: proofId, version: version ?? 0 };
  must(
    "approve" in how
      ? await owner
          .schema("api")
          .rpc("approve_proof", { ...args, amount_sen: how.approve })
      : await owner
          .schema("api")
          .rpc("reject_proof", { ...args, reason: how.reject }),
  );
}

describe("receipt approved (AC-7)", () => {
  it("tells the sender what came in, what it covered and the credit left", async () => {
    const { clubId, owner, player, bookingId } = await clubWithBooking();
    const { proofId } = await sentProof(player.client, [
      { kind: "booking", booking_id: bookingId },
    ]);

    await decide(owner.client, proofId, { approve: 2000 });

    const notice = await onlyNotice(db, clubId, "receipt_approved");
    expect(notice).toMatchObject({
      person_id: player.personId,
      proof_id: proofId,
      dedupe_key: `receipt_approved:${proofId}:${player.personId}`,
    });
    expect(notice.values).toMatchObject({
      amount_received_sen: 2000,
      credit_sen: 500,
      covered: [{ amount_sen: 1500 }],
    });
  });

  it("tells the other person it paid for, naming who paid", async () => {
    const { clubId, owner, gameId, player } = await clubWithBooking();
    const friend = await newPlayer(clubId);
    await book(friend.client, gameId, 4);
    const { proofId } = await sentProof(player.client, [
      { kind: "person", person_id: friend.personId },
    ]);

    await decide(owner.client, proofId, { approve: 1500 });

    const told = await noticesOf(db, clubId, "receipt_approved");
    expect(told.map((row) => row.person_id).sort()).toEqual(
      [player.personId, friend.personId].sort(),
    );
    const theirs = told.find((row) => row.person_id === friend.personId);
    expect(theirs?.values).toMatchObject({
      paid_by_name: player.displayName,
      amount_received_sen: 1500,
    });
  });

  it("does not tell the sender twice for a guest they pay for", async () => {
    const { clubId, owner, gameId, player } = await clubWithBooking();
    const guest = await newPerson(clubId, {
      kind: "guest",
      phone: null,
      responsiblePersonId: player.personId,
    });
    const added = must(
      await owner.client.schema("api").rpc("admin_add_booking", {
        request_id: rid(),
        game_id: gameId,
        slot_no: 5,
        person_id: guest.personId,
      }),
    ) as { booking_id: string };
    const { proofId } = await sentProof(player.client, [
      { kind: "booking", booking_id: added.booking_id },
    ]);

    await decide(owner.client, proofId, { approve: 1500 });

    const told = await noticesOf(db, clubId, "receipt_approved");
    expect(told.map((row) => row.person_id)).toEqual([player.personId]);
  });
});

describe("receipt rejected and hold expired (AC-8, AC-9, AC-14)", () => {
  it("gives the sender the reason and the booking to pay again", async () => {
    const { clubId, owner, player, bookingId } = await clubWithBooking();
    const { proofId } = await sentProof(player.client, [
      { kind: "booking", booking_id: bookingId },
    ]);

    await decide(owner.client, proofId, { reject: "unreadable" });

    const notice = await onlyNotice(db, clubId, "receipt_rejected");
    expect(notice).toMatchObject({
      person_id: player.personId,
      booking_id: bookingId,
      values: { reason: "unreadable", amount_claimed_sen: 1500 },
    });
  });

  it("tells a player their spot was freed, at once even in quiet hours", async () => {
    const { clubId, gameId } = await clubWithGame();
    await setQuietNow(db, clubId, true);
    await db.query(
      "update public.games set payment_timing = 'first', hold_minutes = 30 where id = $1",
      [gameId],
    );
    const player = await newPlayer(clubId);
    const { bookingId } = await book(player.client, gameId, 3);

    const notice = await rolledBack(db, async () => {
      await db.query(
        "update public.bookings set hold_until = now() - interval '1 minute' where id = $1",
        [bookingId],
      );
      await db.query("select app.expire_hold(app.system_actor(), $1)", [
        bookingId,
      ]);
      return onlyNotice(db, clubId, "hold_expired");
    });

    expect(notice).toMatchObject({ person_id: player.personId, urgent: true });
    expect(notice.send_after).toEqual(notice.created_at);
  });
});

describe("the chase and the block warning (AC-10, AC-11, AC-24)", () => {
  /** Kickoff 10 Jan 2031, 21:00 club time: g is 10 Jan. */
  const KICKOFF = new Date("2031-01-10T21:00:00+08:00");
  const on = (day: number, time = "10:00") =>
    `2031-01-${String(day).padStart(2, "0")} ${time}`;

  /** Runs the sweep at each club time, twice, and gives the chase by day. */
  async function chase(
    club: Awaited<ReturnType<typeof clubWithBooking>>,
    times: readonly string[],
    before?: string,
    kickoff: Date = KICKOFF,
  ) {
    return rolledBack(db, async () => {
      await moveKickoff(db, club.gameId, kickoff);
      if (before !== undefined) {
        await db.query(before, [club.clubId]);
      }
      for (const time of times) {
        await sweepAt(db, time, club.clubId);
        await sweepAt(db, time, club.clubId);
      }
      const rows = (await noticesOf(db, club.clubId)).filter((row) =>
        ["payment_overdue", "block_warning"].includes(row.kind),
      );
      return rows
        .map((row) => ({
          day: Number(row.dedupe_key.slice(-2)),
          kind: row.kind,
          blocked: row.values.blocked,
          values: row.values,
        }))
        .sort((a, b) => a.day - b.day);
    });
  }

  const days = Array.from({ length: 10 }, (_, index) => on(13 + index));

  it("chases on days 4, 6 and 8, warns on day 10, then says blocked", async () => {
    const club = await clubWithBooking();

    const sent = await chase(club, days);

    expect(sent.map((row) => [row.day - 10, row.kind, row.blocked])).toEqual([
      [4, "payment_overdue", false],
      [6, "payment_overdue", false],
      [8, "payment_overdue", false],
      [10, "block_warning", undefined],
      [12, "payment_overdue", true],
    ]);
    expect(sent[3]?.values).toMatchObject({
      block_on: "2031-01-21",
      total_sen: 1500,
      games: [{ amount_sen: 1500 }],
    });
  });

  it("follows the club's own due days, repeat and block days", async () => {
    const club = await clubWithBooking();

    const sent = await chase(
      club,
      Array.from({ length: 12 }, (_, index) => on(13 + index)),
      "update public.clubs set pay_due_days = 5, pay_block_days = 14, chase_every_days = 3 where id = $1",
    );

    expect(sent.map((row) => [row.day - 10, row.kind])).toEqual([
      [6, "payment_overdue"],
      [9, "payment_overdue"],
      [12, "payment_overdue"],
      [14, "block_warning"],
    ]);
    expect(sent[3]?.values.block_on).toBe("2031-01-25");
  });

  it("adds nothing off the hour or in quiet hours", async () => {
    const club = await clubWithBooking();
    expect(
      await chase(club, [on(14, "10:30"), on(14, "23:00"), on(14, "07:00")]),
    ).toEqual([]);
  });

  it("chases an excepted player on day 10 instead of warning them", async () => {
    const club = await clubWithBooking();
    must(
      await club.owner.client.schema("api").rpc("set_block_exempt", {
        request_id: rid(),
        person_id: club.player.personId,
        on: true,
        note: "Pays at month end",
      }),
    );

    const sent = await chase(club, [on(20)]);

    expect(sent.map((row) => [row.kind, row.blocked])).toEqual([
      ["payment_overdue", false],
    ]);
  });

  it("says nothing while a receipt waits for approval", async () => {
    const club = await clubWithBooking();
    await sentProof(club.player.client, [
      { kind: "booking", booking_id: club.bookingId },
    ]);

    expect(await chase(club, days)).toEqual([]);
  });

  it("never chases for a team fee", async () => {
    const club = await clubWithGame();
    const player = await newPlayer(club.clubId);
    await charge(club.clubId, player.personId, 5000, { pot: "team" });

    expect(await chase({ ...club, player, bookingId: "" }, days)).toEqual([]);
  });

  it("counts a 23:30 game on its club day, not the next one", async () => {
    const club = await clubWithBooking();

    const sent = await chase(
      club,
      [on(13), on(14)],
      undefined,
      new Date("2031-01-10T23:30:00+08:00"),
    );

    expect(sent.map((row) => row.day)).toEqual([14]);
  });

  it("replaces a reminder still waiting on the warning day", async () => {
    const { clubId, owner, gameId, player } = await clubWithBooking();
    await setQuietNow(db, clubId, false);

    const rows = await rolledBack(db, async () => {
      await hushOtherClubs(db, clubId);
      await moveKickoff(db, gameId, new Date(Date.now() - 10 * DAY));
      await db.query(
        "select app.remind_unpaid(row('person', $1)::app.actor, $2, $3)",
        [owner.personId, rid(), gameId],
      );
      await db.query("select app.notice_sweep(date_trunc('hour', now()))");
      return (await noticesOf(db, clubId)).filter(
        (row) => row.person_id === player.personId,
      );
    });

    const status = Object.fromEntries(
      rows.map((row) => [row.kind, row.whatsapp_status]),
    );
    expect(status).toMatchObject({
      unpaid_reminder: "replaced",
      block_warning: "waiting",
    });
  });
});

describe("payment notices are checked again at send (AC-13)", () => {
  const needed = async (noticeId: string) =>
    (
      await db.query<{ needed: boolean }>(
        "select app.notice_still_needed(n) as needed from public.notices n where id = $1",
        [noticeId],
      )
    ).rows[0]?.needed;

  it("follows the money: receipt sent, rejected, then approved", async () => {
    const { clubId, owner, gameId, player, bookingId } =
      await clubWithBooking();
    await setQuietNow(db, clubId, true);
    await moveKickoff(db, gameId, new Date(Date.now() - 5 * DAY));
    const made = await db.query<{ id: string }>(
      `select app.notify(app.system_actor(), $1, 'payment_overdue', o.payer_person_id,
                null, null, null, null,
                jsonb_build_object('total_sen', o.total_sen, 'games', o.games, 'blocked', false),
                'test:' || gen_random_uuid()::text, false) as id
         from app.overdue_payers($1, now()) o`,
      [clubId],
    );
    const id = made.rows[0]?.id ?? "";
    const send = () =>
      sentProof(player.client, [{ kind: "booking", booking_id: bookingId }]);

    expect(await needed(id)).toBe(true);
    const first = await send();
    expect(await needed(id)).toBe(false);
    await decide(owner.client, first.proofId, { reject: "unreadable" });
    expect(await needed(id)).toBe(true);
    const second = await send();
    await decide(owner.client, second.proofId, { approve: 1500 });
    expect(await needed(id)).toBe(false);
  });

  it.each(["paid", "cancelled"])(
    "drops an unpaid reminder once the game is %s",
    async (why) => {
      const { clubId, owner, gameId, player, bookingId } =
        await clubWithBooking();
      await setQuietNow(db, clubId, true);
      must(
        await owner.client
          .schema("api")
          .rpc("remind_unpaid", { request_id: rid(), game_id: gameId }),
      );
      if (why === "paid") {
        const { proofId } = await sentProof(player.client, [
          { kind: "booking", booking_id: bookingId },
        ]);
        await decide(owner.client, proofId, { approve: 1500 });
      } else {
        await db.query(
          "update public.games set status = 'cancelled' where id = $1",
          [gameId],
        );
      }
      const notice = await onlyNotice(db, clubId, "unpaid_reminder");

      const prepared = await db.query(
        "select app.prepare_notice(app.system_actor(), $1) as data",
        [notice.id],
      );

      expect(prepared.rows[0]?.data).toBeNull();
      expect(
        (await onlyNotice(db, clubId, "unpaid_reminder")).whatsapp_status,
      ).toBe("not_needed");
    },
  );
});

describe("remind unpaid (AC-12)", () => {
  const remind = (client: Client, gameId: string, requestId = rid()) =>
    client
      .schema("api")
      .rpc("remind_unpaid", { request_id: requestId, game_id: gameId });

  it("reminds everyone who owes once a day, and leaves out the actor", async () => {
    const { clubId, owner, gameId, player, bookingId } =
      await clubWithBooking();
    await book(owner.client, gameId, 6);

    const saved = must(await remind(owner.client, gameId)) as {
      count: number;
    };

    expect(saved.count).toBe(1);
    const notice = await onlyNotice(db, clubId, "unpaid_reminder");
    expect(notice).toMatchObject({
      person_id: player.personId,
      booking_id: bookingId,
      values: { amount_sen: 1500 },
    });
    expectRefused(await remind(owner.client, gameId), "already_reminded_today");
  });

  it("holds the messages in quiet hours and says until when", async () => {
    const { clubId, owner, gameId } = await clubWithBooking();
    await setQuietNow(db, clubId, true);

    const saved = must(await remind(owner.client, gameId)) as {
      send_after: string;
    };

    expect(Date.parse(saved.send_after)).toBeGreaterThan(Date.now());
    const state = await db.query(
      "select app.unpaid_reminder_state($1, $2) as state",
      [owner.personId, gameId],
    );
    expect(state.rows[0]?.state).toMatchObject({
      reminded_today: 1,
      can_remind: false,
    });
    expect(Date.parse(state.rows[0]?.state.send_after)).toBe(
      Date.parse(saved.send_after),
    );
  });

  it("works again the next club day", async () => {
    const { clubId, owner, gameId } = await clubWithBooking();
    must(await remind(owner.client, gameId));
    await db.query(
      `update public.notices
          set created_at = created_at - interval '1 day',
              dedupe_key = 'old:' || id::text
        where club_id = $1 and kind = 'unpaid_reminder'`,
      [clubId],
    );

    expect((await remind(owner.client, gameId)).error).toBeNull();
  });

  it("sends a host one reminder for their own and their guest's spot", async () => {
    const { clubId, owner, gameId, player, bookingId } =
      await clubWithBooking();
    const guest = await newPerson(clubId, {
      kind: "guest",
      phone: null,
      responsiblePersonId: player.personId,
    });
    must(
      await owner.client.schema("api").rpc("admin_add_booking", {
        request_id: rid(),
        game_id: gameId,
        slot_no: 5,
        person_id: guest.personId,
      }),
    );

    must(await remind(owner.client, gameId));

    const notice = await onlyNotice(db, clubId, "unpaid_reminder");
    expect(notice).toMatchObject({
      booking_id: bookingId,
      values: { amount_sen: 3000 },
    });
  });

  it("leaves out a player already chased that day, and records nothing when nobody is left", async () => {
    const { clubId, owner, gameId, player } = await clubWithBooking();
    await setQuietNow(db, clubId, false);
    await db.query(
      `select app.notify(app.system_actor(), $1, 'payment_overdue', $2::uuid, null, null, null, null,
                '{}'::jsonb,
                'chase:' || $2::uuid::text || ':' || (now() at time zone 'Asia/Kuala_Lumpur')::date::text,
                false)`,
      [clubId, player.personId],
    );

    expectRefused(await remind(owner.client, gameId), "nothing_to_remind");

    const recorded = await db.query(
      "select 1 from public.activity where club_id = $1 and action = 'unpaid_reminded'",
      [clubId],
    );
    expect(recorded.rowCount).toBe(0);
  });

  it("reminds nobody whose receipt is waiting", async () => {
    const { owner, gameId, player, bookingId } = await clubWithBooking();
    await sentProof(player.client, [
      { kind: "booking", booking_id: bookingId },
    ]);
    expectRefused(await remind(owner.client, gameId), "nothing_to_remind");
  });

  it("is for the owner and helpers with payments only", async () => {
    const { clubId, gameId, player } = await clubWithBooking();
    const cash = await newHelper(db, clubId, ["cash"]);
    const payments = await newHelper(db, clubId, ["payments"]);
    const other = await clubWithOwner();

    expectRefused(await remind(player.client, gameId), "not_allowed");
    expectRefused(await remind(cash.client, gameId), "not_allowed");
    expectRefused(await remind(other.owner.client, gameId), "game_not_found");
    expect((await remind(payments.client, gameId)).error).toBeNull();
  });

  it("gives the same answer to the same request", async () => {
    const { owner, gameId } = await clubWithBooking();
    const requestId = rid();
    const first = must(await remind(owner.client, gameId, requestId));
    expect(must(await remind(owner.client, gameId, requestId))).toEqual(first);
  });
});

describe("the notice settings (AC-23, AC-14)", () => {
  const GOOD = {
    game_reminder_hours: 12,
    chase_every_days: 3,
    quiet_start: "23:00",
    quiet_end: "07:00",
  };
  const save = (client: Client, change: Partial<typeof GOOD> = {}) =>
    client
      .schema("api")
      .rpc("save_notice_settings", { request_id: rid(), ...GOOD, ...change });

  it("records before and after, and leaves held notices as they are", async () => {
    const { clubId, owner, fieldId } = await clubWithOwner();
    await setQuietNow(db, clubId, true);
    const gameId = await newOwnerGame(owner.client, fieldId);
    const player = await newPlayer(clubId);
    await book(player.client, gameId, 3);
    const held = await onlyNotice(db, clubId, "booking_received");

    must(await save(owner.client));

    const row = (
      await db.query(
        "select before, after from public.activity where club_id = $1 and action = 'notice_settings_changed'",
        [clubId],
      )
    ).rows[0];
    expect(row?.after).toEqual(GOOD);
    expect(row?.before).toMatchObject({
      game_reminder_hours: 24,
      chase_every_days: 2,
    });
    expect(
      (await onlyNotice(db, clubId, "booking_received")).send_after,
    ).toEqual(held.send_after);
  });

  it.each([
    { game_reminder_hours: 0 },
    { game_reminder_hours: 73 },
    { chase_every_days: 0 },
    { chase_every_days: 8 },
    { quiet_start: "07:00" },
  ])("refuses %o", async (change) => {
    const { owner } = await clubWithOwner();
    expectRefused(await save(owner.client, change), "invalid_input");
  });

  it("refuses a helper, whatever their powers", async () => {
    const { clubId } = await clubWithOwner();
    const helper = await newHelper(db, clubId, ["payments", "players"]);
    expectRefused(await save(helper.client), "not_allowed");
  });
});
