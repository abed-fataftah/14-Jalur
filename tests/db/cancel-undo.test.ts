import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Client } from "./accounts";
import { activeSlot, book, databaseClient, newPlayer, undo } from "./activity";
import {
  cancelClub,
  cancelGame,
  dropLate,
  endFreeTime,
  kickoffIn,
  liveSen,
  setClubRules,
  settle,
  stop,
} from "./cancellations";
import { balance, expectRefused, must, pay, rid } from "./fixtures";

// Spec 0011, milestone 5: undo of late drops, no show marks, let offs,
// stops and refunds, and what can never be undone (AC-28), and the early
// game reminder for a cutoff of 1 to 48 hours (AC-29).

const HOUR = 3_600_000;
const db = databaseClient();

beforeAll(async () => {
  await db.connect();
});

afterAll(async () => {
  await db.end();
});

const REASON = { reason: "Saved by mistake" };

/** The booking a person holds now in the game. */
async function activeBooking(gameId: string, personId: string) {
  const result = await db.query<{ id: string }>(
    "select id from public.bookings where game_id = $1 and person_id = $2 and status = 'active'",
    [gameId, personId],
  );
  return result.rows[0]?.id;
}

function markNoShow(client: Client, bookingId: string, stillOwes: boolean) {
  return client.schema("api").rpc("mark_no_show", {
    request_id: rid(),
    booking_id: bookingId,
    still_owes: stillOwes,
  });
}

/** Ali paid, then dropped late (under "part" at 50% unless told); gives the drop's activity row. */
async function lateDropClub(lateRule: "part" | "free_if_refilled" = "part") {
  const club = await cancelClub(db);
  await setClubRules(db, club.clubId, { lateRule, latePartPercent: 50 });
  const { bookingId } = await book(club.ali.client, club.gameId, 3);
  await pay(club.clubId, club.ali.personId, 1500);
  await endFreeTime(db, bookingId);
  const dropped = await dropLate(club.ali.client, club.gameId);
  return { ...club, dropId: bookingId, dropActivity: dropped.activity_id };
}

describe("undoing a late drop (AC-28)", () => {
  it("books them again on that spot with the full charge and the money on it", async () => {
    const { clubId, owner, ali, gameId, dropActivity } = await lateDropClub();

    must(await undo(owner.client, dropActivity, REASON));

    expect(await activeSlot(db, gameId, ali.personId)).toBe(3);
    const again = (await activeBooking(gameId, ali.personId)) ?? "";
    expect(await liveSen(db, again)).toBe(1500);
    expect(await balance(clubId, ali.personId)).toEqual({
      owedSen: 0,
      creditSen: 0,
    });
  });

  it("is refused once the drop was refilled", async () => {
    const { clubId, owner, gameId, dropActivity } =
      await lateDropClub("free_if_refilled");
    const carl = await newPlayer(clubId);
    const { bookingId } = await book(carl.client, gameId, 5);
    await endFreeTime(db, bookingId);
    await settle(db, gameId);

    expectRefused(
      await undo(owner.client, dropActivity, REASON),
      "undo_changed_since",
    );
  });

  it("is refused once the drop was let off", async () => {
    const { owner, dropId, dropActivity } = await lateDropClub();
    must(
      await owner.client.schema("api").rpc("let_off", {
        request_id: rid(),
        booking_id: dropId,
        reason: "Rain",
      }),
    );

    expectRefused(
      await undo(owner.client, dropActivity, REASON),
      "undo_changed_since",
    );
  });
});

describe("undoing marks, let offs and stops (AC-28)", () => {
  /** A started game with ali (paid) and abu booked. */
  async function started() {
    const club = await cancelClub(db);
    const ali = await book(club.ali.client, club.gameId, 3);
    const abu = await book(club.abu.client, club.gameId, 4);
    await pay(club.clubId, club.ali.personId, 1500);
    await kickoffIn(db, club.gameId, -30);
    return { ...club, aliId: ali.bookingId, abuId: abu.bookingId };
  }

  it("takes a no show mark off and brings back the charge it let off", async () => {
    const { owner, aliId } = await started();
    const marked = must(await markNoShow(owner.client, aliId, false)) as {
      activity_id: string;
    };
    expect(await liveSen(db, aliId)).toBeUndefined();

    must(await undo(owner.client, marked.activity_id, REASON));

    const row = await db.query<{ no_show_at: Date | null }>(
      "select no_show_at from public.bookings where id = $1",
      [aliId],
    );
    expect(row.rows[0]?.no_show_at).toBeNull();
    expect(await liveSen(db, aliId)).toBe(1500);
  });

  it("brings back a let off charge, and refuses once the game is not open", async () => {
    const { owner, aliId, abuId, gameId } = await started();
    must(await markNoShow(owner.client, aliId, true));
    must(await markNoShow(owner.client, abuId, true));
    const first = must(
      await owner.client.schema("api").rpc("let_off", {
        request_id: rid(),
        booking_id: aliId,
        reason: "Rain",
      }),
    ) as { activity_id: string };
    const second = must(
      await owner.client.schema("api").rpc("let_off", {
        request_id: rid(),
        booking_id: abuId,
        reason: "Rain",
      }),
    ) as { activity_id: string };

    must(await undo(owner.client, first.activity_id, REASON));
    expect(await liveSen(db, aliId)).toBe(1500);

    await db.query(
      "update public.games set status = 'cancelled' where id = $1",
      [gameId],
    );
    expectRefused(
      await undo(owner.client, second.activity_id, REASON),
      "game_not_open",
    );
  });

  it("puts a let off charge back at the stop price at most", async () => {
    const { owner, aliId, gameId } = await started();
    must(await markNoShow(owner.client, aliId, true));
    const letOff = must(
      await owner.client.schema("api").rpc("let_off", {
        request_id: rid(),
        booking_id: aliId,
        reason: "Rain",
      }),
    ) as { activity_id: string };
    must(await stop(db, owner.client, gameId, 500));

    must(await undo(owner.client, letOff.activity_id, REASON));

    expect(await liveSen(db, aliId)).toBe(500);
  });

  it("undoes stops one at a time, back to the full price", async () => {
    const { owner, aliId, abuId, gameId } = await started();
    const first = must(await stop(db, owner.client, gameId, 500)) as {
      activity_id: string;
    };
    const second = must(await stop(db, owner.client, gameId, 0)) as {
      activity_id: string;
    };

    must(await undo(owner.client, second.activity_id, REASON));
    expect(await liveSen(db, aliId)).toBe(500);
    expect(await liveSen(db, abuId)).toBe(500);

    must(await undo(owner.client, first.activity_id, REASON));
    expect(await liveSen(db, aliId)).toBe(1500);
    expect(await liveSen(db, abuId)).toBe(1500);
    const game = await db.query<{ stopped_price_sen: number | null }>(
      "select stopped_price_sen from public.games where id = $1",
      [gameId],
    );
    expect(game.rows[0]?.stopped_price_sen).toBeNull();
  });

  it("refuses to undo the first stop while a later one stands", async () => {
    const { owner, gameId } = await started();
    const first = must(await stop(db, owner.client, gameId, 500)) as {
      activity_id: string;
    };
    must(await stop(db, owner.client, gameId, 0));

    expectRefused(
      await undo(owner.client, first.activity_id, REASON),
      "undo_changed_since",
    );
  });

  it("refuses to undo a stop after the 7 days", async () => {
    const { owner, gameId } = await started();
    const stopped = must(await stop(db, owner.client, gameId, 500)) as {
      activity_id: string;
    };
    await kickoffIn(db, gameId, -8 * 24 * 60);

    expectRefused(
      await undo(owner.client, stopped.activity_id, REASON),
      "mark_window_closed",
    );
  });

  it("refuses to undo a booking while it is marked as a no show", async () => {
    const club = await cancelClub(db);
    const placed = await book(club.ali.client, club.gameId, 3);
    await kickoffIn(db, club.gameId, -30);
    must(await markNoShow(club.owner.client, placed.bookingId, true));

    expectRefused(
      await undo(club.owner.client, placed.activityId, REASON),
      "undo_changed_since",
    );
  });
});

describe("undoing a refund (AC-28)", () => {
  it("needs a reason, then gives the money back as credit", async () => {
    const { clubId, owner, ali } = await cancelClub(db);
    await pay(clubId, ali.personId, 1500);
    const refunded = must(
      await owner.client.schema("api").rpc("record_refund", {
        request_id: rid(),
        payer_person_id: ali.personId,
        method: "transfer",
        amount_sen: 1500,
      }),
    ) as { activity_id: string };

    expectRefused(
      await undo(owner.client, refunded.activity_id),
      "reason_required",
    );
    must(await undo(owner.client, refunded.activity_id, REASON));

    expect((await balance(clubId, ali.personId)).creditSen).toBe(1500);
  });
});

describe("what can never be undone (AC-28)", () => {
  it("refuses to undo a cancelled game", async () => {
    const { owner, gameId } = await cancelClub(db);
    const cancelled = must(await cancelGame(owner.client, gameId)) as {
      activity_id: string;
    };

    expectRefused(
      await undo(owner.client, cancelled.activity_id, REASON),
      "activity_not_undoable",
    );
  });

  it("refuses to undo an accepted hand over", async () => {
    const { clubId, owner, ali, abu, gameId } = await cancelClub(db);
    await setClubRules(db, clubId, { handOverOn: true });
    await book(ali.client, gameId, 3);
    must(
      await ali.client.schema("api").rpc("offer_spot", {
        request_id: rid(),
        game_id: gameId,
        to_person_id: abu.personId,
      }),
    );
    const handover = await db.query<{ id: string }>(
      "select id from public.spot_handovers where game_id = $1",
      [gameId],
    );
    const accepted = must(
      await abu.client.schema("api").rpc("answer_handover", {
        request_id: rid(),
        handover_id: handover.rows[0]?.id ?? "",
        accept: true,
      }),
    ) as { activity_id: string };

    expectRefused(
      await undo(owner.client, accepted.activity_id, REASON),
      "activity_not_undoable",
    );
  });
});

describe("the early game reminder (AC-29)", () => {
  /** A game at 9 PM club time, with the club reminder at 24 hours. */
  async function reminderGame(quiet: { start: string; end: string }) {
    const { clubId, gameId } = await cancelClub(db);
    await db.query(
      `update public.clubs
          set game_reminder_hours = 24, quiet_start = $2, quiet_end = $3
        where id = $1`,
      [clubId, quiet.start, quiet.end],
    );
    return gameId;
  }

  async function dueBefore(gameId: string, cancelHours: number) {
    await db.query("update public.games set cancel_hours = $2 where id = $1", [
      gameId,
      cancelHours,
    ]);
    const result = await db.query<{ due: Date; starts_at: Date }>(
      "select app.reminder_due_at(g) as due, g.starts_at from public.games g where g.id = $1",
      [gameId],
    );
    const row = result.rows[0];
    return ((row?.starts_at.getTime() ?? 0) - (row?.due.getTime() ?? 0)) / HOUR;
  }

  it("goes out 3 hours before a 24 hour cutoff", async () => {
    const gameId = await reminderGame({ start: "02:00", end: "03:00" });

    expect(await dueBefore(gameId, 24)).toBe(27);
  });

  it("goes 1 hour before quiet hours when the early time falls in them", async () => {
    // 27 hours before 9 PM is 6 PM the day before, inside 5 to 7 PM quiet.
    const gameId = await reminderGame({ start: "17:00", end: "19:00" });

    expect(await dueBefore(gameId, 24)).toBe(29);
  });

  it("keeps the normal time for a cutoff over 48 hours, or of 0", async () => {
    const gameId = await reminderGame({ start: "02:00", end: "03:00" });

    expect(await dueBefore(gameId, 72)).toBe(24);
    expect(await dueBefore(gameId, 0)).toBe(24);
  });
});
