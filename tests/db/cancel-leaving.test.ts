import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  adminRemove,
  book,
  clubWithOwner,
  databaseClient,
  gameArgs,
  newHelper,
  newPlayer,
} from "./activity";
import {
  bookingRow,
  cancelClub,
  dropLate,
  endFreeTime,
  kickoffIn,
  leave,
  liveChargeId,
  liveSen,
  setClubRules,
  settle,
  updateGame,
} from "./cancellations";
import { expectRefused, must, openSen, pay, rid } from "./fixtures";
import { noticesOf } from "./notices";
import { sentProof } from "./payments";

// Spec 0011, milestone 1: the cutoff (AC-1), free leaving time (AC-2), free
// and late leaving (AC-3, AC-4), the late rules (AC-5), refills (AC-6),
// coming back (AC-7), the admin's late removal (AC-8), paying a late debt
// (AC-9), the owner's late notice (AC-30), going live (AC-31) and the
// settings (AC-32). Writes go through the api wrappers; time passing is
// played by moving free_until or the kickoff in the database.

const HOUR = 3_600_000;
const db = databaseClient();

beforeAll(async () => {
  await db.connect();
});

afterAll(async () => {
  await db.end();
});

async function gameCancelHours(gameId: string): Promise<number> {
  const result = await db.query<{ cancel_hours: number }>(
    "select cancel_hours from public.games where id = $1",
    [gameId],
  );
  return result.rows[0]?.cancel_hours ?? -1;
}

async function kickoffOf(gameId: string): Promise<Date> {
  const result = await db.query<{ starts_at: Date }>(
    "select starts_at from public.games where id = $1",
    [gameId],
  );
  return result.rows[0]?.starts_at ?? new Date(0);
}

describe("the cutoff on a game (AC-1)", () => {
  it("fills a new game's cutoff from the club's hours", async () => {
    const { clubId, owner, fieldId } = await clubWithOwner();
    await setClubRules(db, clubId, { cancelHours: 6 });

    const made = must(
      await owner.client.schema("api").rpc("create_game", gameArgs(fieldId)),
    ) as { game_id: string };

    expect(await gameCancelHours(made.game_id)).toBe(6);
  });

  it("keeps the hours the form gives for one game", async () => {
    const { owner, fieldId } = await clubWithOwner();

    const made = must(
      await owner.client
        .schema("api")
        .rpc("create_game", { ...gameArgs(fieldId), cancel_hours: 0 }),
    ) as { game_id: string };

    expect(await gameCancelHours(made.game_id)).toBe(0);
  });

  it("refuses hours above 168", async () => {
    const { owner, fieldId } = await clubWithOwner();

    const result = await owner.client
      .schema("api")
      .rpc("create_game", { ...gameArgs(fieldId), cancel_hours: 169 });

    expectRefused(result, "invalid_input");
  });

  it("copies the hours to a weekly series", async () => {
    const { owner, fieldId } = await clubWithOwner();

    const made = must(
      await owner.client.schema("api").rpc("create_game", {
        ...gameArgs(fieldId, { weekly: true }),
        cancel_hours: 12,
      }),
    ) as { game_id: string };

    const series = await db.query<{ cancel_hours: number }>(
      `select s.cancel_hours from public.game_series s
         join public.games g on g.series_id = s.id
        where g.id = $1`,
      [made.game_id],
    );
    expect(series.rows[0]?.cancel_hours).toBe(12);
  });

  it("changes no existing game when the club's hours change", async () => {
    const { clubId, owner, gameId } = await cancelClub(db);

    must(
      await owner.client.schema("api").rpc("save_cancel_settings", {
        request_id: rid(),
        cancel_hours: 2,
        late_rule: "free_if_refilled",
        late_part_percent: 50,
        hand_over_on: false,
      }),
    );

    expect(await gameCancelHours(gameId)).toBe(24);
    const club = await db.query<{ cancel_hours: number }>(
      "select cancel_hours from public.clubs where id = $1",
      [clubId],
    );
    expect(club.rows[0]?.cancel_hours).toBe(2);
  });

  it("changes one game's hours through an edit", async () => {
    const { owner, gameId } = await cancelClub(db);

    must(await updateGame(db, owner.client, gameId, { cancelHours: 12 }));

    expect(await gameCancelHours(gameId)).toBe(12);
  });
});

describe("free leaving time (AC-2)", () => {
  it("gives a booking made before the cutoff the cutoff itself", async () => {
    const { ali, gameId } = await cancelClub(db);

    const { bookingId } = await book(ali.client, gameId, 3);

    const booking = await bookingRow(db, bookingId);
    const kickoff = await kickoffOf(gameId);
    expect(booking.free_until.getTime()).toBe(kickoff.getTime() - 24 * HOUR);
  });

  it("gives a booking after the cutoff 30 minutes from now", async () => {
    const { ali, gameId } = await cancelClub(db);
    await kickoffIn(db, gameId, 5 * 60);
    const before = Date.now();

    const { bookingId } = await book(ali.client, gameId, 3);

    const freeUntil = (await bookingRow(db, bookingId)).free_until.getTime();
    expect(freeUntil).toBeGreaterThanOrEqual(before + 30 * 60_000 - 5_000);
    expect(freeUntil).toBeLessThanOrEqual(Date.now() + 30 * 60_000 + 5_000);
  });

  it("never gives free time past the kickoff", async () => {
    const { ali, gameId } = await cancelClub(db);
    await kickoffIn(db, gameId, 10);

    const { bookingId } = await book(ali.client, gameId, 3);

    const booking = await bookingRow(db, bookingId);
    expect(booking.free_until.getTime()).toBe(
      (await kickoffOf(gameId)).getTime(),
    );
  });

  it("gives no second 30 minutes to someone who left after the cutoff", async () => {
    const { ali, gameId } = await cancelClub(db);
    await kickoffIn(db, gameId, 5 * 60);
    await book(ali.client, gameId, 3);
    must(await leave(ali.client, gameId));

    const again = await book(ali.client, gameId, 3);

    const booking = await bookingRow(db, again.bookingId);
    expect(booking.free_until.getTime()).toBeLessThanOrEqual(Date.now());
  });
});

describe("leaving free (AC-3)", () => {
  it("ends the booking and reverses its charge, with no late mark", async () => {
    const { ali, gameId } = await cancelClub(db);
    const { bookingId } = await book(ali.client, gameId, 3);

    const left = must(await leave(ali.client, gameId)) as {
      late: boolean;
      owes_sen: number;
    };

    expect(left).toMatchObject({ late: false, owes_sen: 0 });
    const booking = await bookingRow(db, bookingId);
    expect(booking.status).toBe("cancelled");
    expect(booking.late_drop_at).toBeNull();
    expect(await liveSen(db, bookingId)).toBeUndefined();
  });

  it("lets a player leave free during an unpaid hold, after the free time", async () => {
    const { ali, gameId } = await cancelClub(db);
    await db.query(
      "update public.games set payment_timing = 'first', hold_minutes = 30 where id = $1",
      [gameId],
    );
    const { bookingId } = await book(ali.client, gameId, 3);
    await endFreeTime(db, bookingId);

    const left = must(await leave(ali.client, gameId)) as { late: boolean };

    expect(left.late).toBe(false);
    expect((await bookingRow(db, bookingId)).late_drop_at).toBeNull();
  });

  it("makes a hold that runs out after the free time a late drop once a receipt reached it", async () => {
    const { ali, gameId } = await cancelClub(db);
    await setClubRules(db, await clubOf(gameId), { lateRule: "full" });
    await db.query(
      "update public.games set payment_timing = 'first', hold_minutes = 30 where id = $1",
      [gameId],
    );
    const { bookingId } = await book(ali.client, gameId, 3);
    // A receipt that reached the booking, then was taken back: no way out.
    const { proofId } = await sentProof(ali.client, [
      { kind: "booking", booking_id: bookingId },
    ]);
    const proof = await db.query<{ version: number }>(
      "select version from public.payment_proofs where id = $1",
      [proofId],
    );
    must(
      await ali.client.schema("api").rpc("withdraw_proof", {
        request_id: rid(),
        proof_id: proofId,
        version: proof.rows[0]?.version ?? 0,
      }),
    );
    await endFreeTime(db, bookingId);
    await db.query(
      "update public.bookings set hold_until = now() - interval '1 second' where id = $1",
      [bookingId],
    );

    await db.query("select app.expire_hold(app.system_actor(), $1)", [
      bookingId,
    ]);

    const booking = await bookingRow(db, bookingId);
    expect(booking.status).toBe("expired");
    expect(booking.late_drop_at).not.toBeNull();
  });
});

async function clubOf(gameId: string): Promise<string> {
  const result = await db.query<{ club_id: string }>(
    "select club_id from public.games where id = $1",
    [gameId],
  );
  return result.rows[0]?.club_id ?? "";
}

describe("leaving late (AC-4)", () => {
  it("refuses a late leave that was not confirmed, keeping the booking", async () => {
    const { ali, gameId } = await cancelClub(db);
    const { bookingId } = await book(ali.client, gameId, 3);
    await endFreeTime(db, bookingId);

    const result = await leave(ali.client, gameId);

    expectRefused(result, "cutoff_passed");
    expect((await bookingRow(db, bookingId)).status).toBe("active");
  });

  it("records a confirmed late leave with a copy of the rule and frees the spot", async () => {
    const { ali, abu, gameId } = await cancelClub(db);
    const { bookingId } = await book(ali.client, gameId, 3);
    await endFreeTime(db, bookingId);

    const left = await dropLate(ali.client, gameId);

    expect(left).toMatchObject({ late: true, owes_sen: 1500 });
    const booking = await bookingRow(db, bookingId);
    expect(booking.status).toBe("cancelled");
    expect(booking.late_drop_at).not.toBeNull();
    expect(booking.late_rule).toBe("free_if_refilled");
    expect(await liveSen(db, bookingId)).toBe(1500);
    // The spot is free for someone else at once.
    await book(abu.client, gameId, 3);
  });

  it("refuses leaving from kickoff", async () => {
    const { ali, gameId } = await cancelClub(db);
    await book(ali.client, gameId, 3);
    await kickoffIn(db, gameId, -1);

    expectRefused(await leave(ali.client, gameId, true), "game_started");
  });
});

describe("the late rules (AC-5)", () => {
  it("keeps the full charge under full", async () => {
    const { clubId, ali, gameId } = await cancelClub(db);
    await setClubRules(db, clubId, { lateRule: "full" });
    const { bookingId } = await book(ali.client, gameId, 3);
    await endFreeTime(db, bookingId);

    const left = await dropLate(ali.client, gameId);

    expect(left.owes_sen).toBe(1500);
    expect(await liveSen(db, bookingId)).toBe(1500);
  });

  it("shrinks the charge to the percent under part, to the nearest 10 sen", async () => {
    const { clubId, ali, gameId } = await cancelClub(db, { priceSen: 1550 });
    await setClubRules(db, clubId, { lateRule: "part", latePartPercent: 50 });
    const { bookingId } = await book(ali.client, gameId, 3);
    await endFreeTime(db, bookingId);

    const left = await dropLate(ali.client, gameId);

    expect(left.owes_sen).toBe(780);
    expect(await liveSen(db, bookingId)).toBe(780);
  });

  it("owes at least 10 sen under part", async () => {
    const result = await db.query<{ sen: number }>(
      "select app.late_part_sen(15, 1) as sen",
    );
    expect(result.rows[0]?.sen).toBe(10);
  });

  it("never owes more than the old charge under part", async () => {
    const result = await db.query<{ sen: number }>(
      "select app.late_part_sen(5, 99) as sen",
    );
    expect(result.rows[0]?.sen).toBe(5);
  });

  it("uses the rule copied on the drop, not a later club change", async () => {
    const { clubId, ali, gameId } = await cancelClub(db);
    await setClubRules(db, clubId, { lateRule: "full" });
    const { bookingId } = await book(ali.client, gameId, 3);
    await endFreeTime(db, bookingId);
    await dropLate(ali.client, gameId);

    await setClubRules(db, clubId, { lateRule: "part", latePartPercent: 10 });
    await settle(db, gameId);

    const booking = await bookingRow(db, bookingId);
    expect(booking.late_rule).toBe("full");
    expect(await liveSen(db, bookingId)).toBe(1500);
  });

  it("records a drop on a free game and charges nothing", async () => {
    const { ali, gameId } = await cancelClub(db, { priceSen: 0 });
    const { bookingId } = await book(ali.client, gameId, 3);
    await endFreeTime(db, bookingId);

    const left = await dropLate(ali.client, gameId);

    expect(left.owes_sen).toBe(0);
    expect((await bookingRow(db, bookingId)).late_drop_at).not.toBeNull();
    expect(await liveSen(db, bookingId)).toBeUndefined();
  });
});

/** A club where ali dropped late under free_if_refilled; gives the drop. */
async function droppedClub() {
  const club = await cancelClub(db);
  const { bookingId } = await book(club.ali.client, club.gameId, 3);
  await endFreeTime(db, bookingId);
  await dropLate(club.ali.client, club.gameId);
  return { ...club, dropId: bookingId };
}

describe("refills (AC-6)", () => {
  it("frees the late dropper once a new booking's own free time has ended", async () => {
    const { clubId, gameId, dropId } = await droppedClub();
    const carl = await newPlayer(clubId);
    const { bookingId } = await book(carl.client, gameId, 5);

    expect(await settle(db, gameId)).toBe(0);
    expect(await liveSen(db, dropId)).toBe(1500);

    await endFreeTime(db, bookingId);
    await settle(db, gameId);

    expect(await liveSen(db, dropId)).toBeUndefined();
    expect((await bookingRow(db, dropId)).refilled_by_booking_id).toBe(
      bookingId,
    );
  });

  it("tells the late dropper they no longer owe", async () => {
    const { clubId, ali, gameId } = await droppedClub();
    const carl = await newPlayer(clubId);
    const { bookingId } = await book(carl.client, gameId, 5);
    await endFreeTime(db, bookingId);

    await settle(db, gameId);

    const told = await noticesOf(db, clubId, "late_drop_refilled");
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ person_id: ali.personId });
    expect(told[0]?.values.amount_sen).toBe(1500);
  });

  it("frees the earliest drop first, one per new booking", async () => {
    const { clubId, abu, gameId, dropId } = await droppedClub();
    const second = await book(abu.client, gameId, 4);
    await endFreeTime(db, second.bookingId);
    await dropLate(abu.client, gameId);
    const carl = await newPlayer(clubId);
    const { bookingId } = await book(carl.client, gameId, 5);
    await endFreeTime(db, bookingId);

    await settle(db, gameId);

    expect(await liveSen(db, dropId)).toBeUndefined();
    expect(await liveSen(db, second.bookingId)).toBe(1500);
  });

  it("frees nobody when the new player leaves in their free time", async () => {
    const { clubId, gameId, dropId } = await droppedClub();
    const carl = await newPlayer(clubId);
    await book(carl.client, gameId, 5);
    must(await leave(carl.client, gameId));

    await settle(db, gameId);

    expect(await liveSen(db, dropId)).toBe(1500);
  });

  it("does not count someone who was booked when the drop happened", async () => {
    const club = await cancelClub(db);
    const dave = await newPlayer(club.clubId);
    await book(dave.client, club.gameId, 6);
    const drop = await book(club.ali.client, club.gameId, 3);
    await endFreeTime(db, drop.bookingId);
    await dropLate(club.ali.client, club.gameId);
    // Dave leaves free and books again after the drop.
    must(await leave(dave.client, club.gameId));
    const again = await book(dave.client, club.gameId, 6);
    await endFreeTime(db, again.bookingId);

    await settle(db, club.gameId);

    expect(await liveSen(db, drop.bookingId)).toBe(1500);
  });

  it("never refills under full", async () => {
    const club = await cancelClub(db);
    await setClubRules(db, club.clubId, { lateRule: "full" });
    const drop = await book(club.ali.client, club.gameId, 3);
    await endFreeTime(db, drop.bookingId);
    await dropLate(club.ali.client, club.gameId);
    const carl = await newPlayer(club.clubId);
    const { bookingId } = await book(carl.client, club.gameId, 5);
    await endFreeTime(db, bookingId);

    await settle(db, club.gameId);

    expect(await liveSen(db, drop.bookingId)).toBe(1500);
  });

  it("charges nobody again when the new player leaves later", async () => {
    const { clubId, gameId, dropId } = await droppedClub();
    const carl = await newPlayer(clubId);
    const { bookingId } = await book(carl.client, gameId, 5);
    await endFreeTime(db, bookingId);
    await settle(db, gameId);

    await dropLate(carl.client, gameId);
    await settle(db, gameId);

    expect(await liveSen(db, dropId)).toBeUndefined();
  });
});

describe("coming back (AC-7)", () => {
  it("removes the late drop and its charge when the dropper books again", async () => {
    const { ali, gameId, dropId } = await droppedClub();

    const again = await book(ali.client, gameId, 3);

    expect(await liveSen(db, dropId)).toBeUndefined();
    expect(await liveSen(db, again.bookingId)).toBe(1500);
  });

  it("gives the new booking no 30 minutes after the cutoff", async () => {
    const { ali, gameId } = await cancelClub(db);
    await kickoffIn(db, gameId, 5 * 60);
    const first = await book(ali.client, gameId, 3);
    await endFreeTime(db, first.bookingId);
    await dropLate(ali.client, gameId);

    const again = await book(ali.client, gameId, 3);

    expect(
      (await bookingRow(db, again.bookingId)).free_until.getTime(),
    ).toBeLessThanOrEqual(Date.now());
  });
});

describe("the admin's late removal (AC-8)", () => {
  it("removes free with the switch off, reversing the charge", async () => {
    const { owner, ali, gameId } = await cancelClub(db);
    const { bookingId } = await book(ali.client, gameId, 3);
    await endFreeTime(db, bookingId);

    await adminRemove(owner.client, bookingId);

    const booking = await bookingRow(db, bookingId);
    expect(booking.status).toBe("removed");
    expect(booking.late_drop_at).toBeNull();
    expect(await liveSen(db, bookingId)).toBeUndefined();
  });

  it("works like the player's own late drop with the switch on", async () => {
    const { clubId, owner, ali, gameId } = await cancelClub(db);
    const { bookingId } = await book(ali.client, gameId, 3);
    await endFreeTime(db, bookingId);

    must(
      await owner.client.schema("api").rpc("admin_remove_booking", {
        request_id: rid(),
        booking_id: bookingId,
        dropped_late: true,
      }),
    );

    const booking = await bookingRow(db, bookingId);
    expect(booking.status).toBe("cancelled");
    expect(booking.late_drop_at).not.toBeNull();
    expect(await liveSen(db, bookingId)).toBe(1500);
    const told = await noticesOf(db, clubId, "booking_removed");
    expect(told.at(-1)?.values.owes_sen).toBe(1500);
  });

  it("refuses the switch for a player still in free time", async () => {
    const { owner, ali, gameId } = await cancelClub(db);
    const { bookingId } = await book(ali.client, gameId, 3);

    const result = await owner.client
      .schema("api")
      .rpc("admin_remove_booking", {
        request_id: rid(),
        booking_id: bookingId,
        dropped_late: true,
      });

    expectRefused(result, "invalid_input");
    expect((await bookingRow(db, bookingId)).status).toBe("active");
  });
});

describe("paying a late debt (AC-9)", () => {
  it("shows the debt on the dropper's pay state", async () => {
    const { ali, gameId, dropId } = await droppedClub();

    const rows = must(
      await ali.client
        .schema("api")
        .rpc("my_booking_pay_state", { game_id: gameId }),
    ) as { booking_id: string; owed_sen: number; dropped_late: boolean }[];

    expect(rows[0]).toMatchObject({
      booking_id: dropId,
      owed_sen: 1500,
      dropped_late: true,
    });
  });

  it("takes a payment on the ended booking's charge", async () => {
    const { clubId, ali, dropId } = await droppedClub();
    const chargeId = (await liveChargeId(db, dropId)) ?? "";

    await pay(clubId, ali.personId, 1500, { chargeIds: [chargeId] });

    expect(await openSen(chargeId)).toBe(0);
  });
});

describe("the owner's late notice (AC-30)", () => {
  it("tells the owner in the app only, never on WhatsApp", async () => {
    const { clubId, owner, ali, gameId } = await cancelClub(db);
    const { bookingId } = await book(ali.client, gameId, 3);
    await endFreeTime(db, bookingId);

    await dropLate(ali.client, gameId);

    const told = await noticesOf(db, clubId, "late_drop");
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({
      person_id: owner.personId,
      whatsapp_status: "opted_out",
    });
  });
});

describe("going live (AC-31)", () => {
  it("leaves no booking without a free leaving time", async () => {
    const result = await db.query<{ n: number }>(
      `select count(*)::int as n from public.bookings
        where free_until is null or free_until = '-infinity'`,
    );
    expect(result.rows[0]?.n).toBe(0);
  });
});

describe("the cancel rules settings (AC-32)", () => {
  const settings = {
    cancel_hours: 6,
    late_rule: "part",
    late_part_percent: 40,
    hand_over_on: true,
  };

  it("saves the owner's four settings", async () => {
    const { clubId, owner } = await cancelClub(db);

    must(
      await owner.client
        .schema("api")
        .rpc("save_cancel_settings", { request_id: rid(), ...settings }),
    );

    const club = await db.query(
      "select cancel_hours, late_rule, late_part_percent, hand_over_on from public.clubs where id = $1",
      [clubId],
    );
    expect(club.rows[0]).toEqual(settings);
  });

  it("refuses a helper, whatever their powers", async () => {
    const { clubId } = await cancelClub(db);
    const helper = await newHelper(db, clubId, [
      "games",
      "payments",
      "bookings",
    ]);

    const result = await helper.client
      .schema("api")
      .rpc("save_cancel_settings", { request_id: rid(), ...settings });

    expectRefused(result, "not_allowed");
  });

  it.each([
    { late_part_percent: 0 },
    { late_part_percent: 100 },
    { cancel_hours: 169 },
    { late_rule: "half" },
  ])("refuses %o", async (bad) => {
    const { owner } = await cancelClub(db);

    const result = await owner.client
      .schema("api")
      .rpc("save_cancel_settings", {
        request_id: rid(),
        ...settings,
        ...bad,
      });

    expectRefused(result, "invalid_input");
  });
});
