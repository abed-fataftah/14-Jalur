import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Client } from "./accounts";
import { book, databaseClient, newPlayer } from "./activity";
import {
  bookingRow,
  cancelClub,
  cancelGame,
  endFreeTime,
  leave,
  liveSen,
  setClubRules,
  settle,
  updateGame,
} from "./cancellations";
import { balance, expectRefused, must, pay, rid } from "./fixtures";
import { noticesOf } from "./notices";
import { oweOldGame } from "./waitlist";

// Spec 0011, milestone 4: handing a spot to a friend. Offers (AC-25), the
// friend's answer (AC-26) and offers that end by themselves (AC-27). Each
// test makes its own club with hand overs switched on unless it says so.

const db = databaseClient();

beforeAll(async () => {
  await db.connect();
});

afterAll(async () => {
  await db.end();
});

function offer(client: Client, gameId: string, toPersonId: string) {
  return client.schema("api").rpc("offer_spot", {
    request_id: rid(),
    game_id: gameId,
    to_person_id: toPersonId,
  });
}

function withdraw(client: Client, handoverId: string) {
  return client.schema("api").rpc("withdraw_handover", {
    request_id: rid(),
    handover_id: handoverId,
  });
}

function answer(client: Client, handoverId: string, accept: boolean) {
  return client.schema("api").rpc("answer_handover", {
    request_id: rid(),
    handover_id: handoverId,
    accept,
  });
}

async function handoverStatus(handoverId: string): Promise<string> {
  const result = await db.query<{ status: string }>(
    "select status from public.spot_handovers where id = $1",
    [handoverId],
  );
  return result.rows[0]?.status ?? "";
}

async function onlyHandover(gameId: string): Promise<string> {
  const result = await db.query<{ id: string }>(
    "select id from public.spot_handovers where game_id = $1 order by created_at desc limit 1",
    [gameId],
  );
  return result.rows[0]?.id ?? "";
}

/** A club with hand overs on; ali is booked on slot 3 and offered it to abu. */
async function offeredClub() {
  const club = await cancelClub(db);
  await setClubRules(db, club.clubId, { handOverOn: true });
  const { bookingId } = await book(club.ali.client, club.gameId, 3);
  must(await offer(club.ali.client, club.gameId, club.abu.personId));
  return {
    ...club,
    aliBookingId: bookingId,
    handoverId: await onlyHandover(club.gameId),
  };
}

async function activeBookingOf(
  gameId: string,
  personId: string,
): Promise<string | undefined> {
  const result = await db.query<{ id: string }>(
    "select id from public.bookings where game_id = $1 and person_id = $2 and status = 'active'",
    [gameId, personId],
  );
  return result.rows[0]?.id;
}

describe("offering a spot (AC-25)", () => {
  it("is refused while the club's switch is off", async () => {
    const { ali, abu, gameId } = await cancelClub(db);
    await book(ali.client, gameId, 3);

    expectRefused(
      await offer(ali.client, gameId, abu.personId),
      "hand_over_off",
    );
  });

  it("keeps the spot and the bill with the player, and tells the friend", async () => {
    const { clubId, abu, aliBookingId, handoverId } = await offeredClub();

    expect(await handoverStatus(handoverId)).toBe("waiting");
    expect((await bookingRow(db, aliBookingId)).status).toBe("active");
    expect(await liveSen(db, aliBookingId)).toBe(1500);
    const told = await noticesOf(db, clubId, "handover_offered");
    expect(told.map((row) => row.person_id)).toEqual([abu.personId]);
  });

  it("allows one waiting offer per booking", async () => {
    const { clubId, ali, gameId } = await offeredClub();
    const carl = await newPlayer(clubId);

    expectRefused(
      await offer(ali.client, gameId, carl.personId),
      "already_offered",
    );
  });

  it("allows at most 5 offers per player per game", async () => {
    const { clubId, ali, gameId, handoverId } = await offeredClub();
    must(await withdraw(ali.client, handoverId));
    for (let made = 1; made < 5; made += 1) {
      const friend = await newPlayer(clubId);
      must(await offer(ali.client, gameId, friend.personId));
      must(await withdraw(ali.client, await onlyHandover(gameId)));
    }
    const sixth = await newPlayer(clubId);

    expectRefused(
      await offer(ali.client, gameId, sixth.personId),
      "too_many_handovers",
    );
  });

  it("refuses a friend already booked in the game", async () => {
    const club = await cancelClub(db);
    await setClubRules(db, club.clubId, { handOverOn: true });
    await book(club.ali.client, club.gameId, 3);
    await book(club.abu.client, club.gameId, 4);

    expectRefused(
      await offer(club.ali.client, club.gameId, club.abu.personId),
      "already_booked",
    );
  });

  it("refuses an offer to yourself", async () => {
    const club = await cancelClub(db);
    await setClubRules(db, club.clubId, { handOverOn: true });
    await book(club.ali.client, club.gameId, 3);

    expectRefused(
      await offer(club.ali.client, club.gameId, club.ali.personId),
      "invalid_input",
    );
  });

  it("takes an offer back, and lets only the player do it", async () => {
    const { ali, abu, aliBookingId, handoverId } = await offeredClub();

    expectRefused(await withdraw(abu.client, handoverId), "handover_ended");
    must(await withdraw(ali.client, handoverId));

    expect(await handoverStatus(handoverId)).toBe("withdrawn");
    expect((await bookingRow(db, aliBookingId)).status).toBe("active");
  });
});

describe("the friend's answer (AC-26)", () => {
  it("moves the spot to the friend for what the first player was charged, with no late drop", async () => {
    const { clubId, owner, ali, abu, gameId, aliBookingId, handoverId } =
      await offeredClub();
    await pay(clubId, ali.personId, 1500);
    // A later price for new bookings only does not change what abu pays.
    must(
      await updateGame(db, owner.client, gameId, {
        priceSen: 2000,
        repriceBooked: false,
      }),
    );
    await endFreeTime(db, aliBookingId);

    must(await answer(abu.client, handoverId, true));

    const first = await bookingRow(db, aliBookingId);
    expect(first.status).not.toBe("active");
    expect(first.late_drop_at).toBeNull();
    expect(await liveSen(db, aliBookingId)).toBeUndefined();
    expect((await balance(clubId, ali.personId)).creditSen).toBe(1500);
    const friendBooking = (await activeBookingOf(gameId, abu.personId)) ?? "";
    expect(await liveSen(db, friendBooking)).toBe(1500);
    expect(await handoverStatus(handoverId)).toBe("accepted");
  });

  it("gives the friend the first player's free time, never more", async () => {
    const { abu, gameId, aliBookingId, handoverId } = await offeredClub();
    await endFreeTime(db, aliBookingId);
    const freeUntil = (await bookingRow(db, aliBookingId)).free_until;

    must(await answer(abu.client, handoverId, true));

    const friendBooking = (await activeBookingOf(gameId, abu.personId)) ?? "";
    expect((await bookingRow(db, friendBooking)).free_until).toEqual(freeUntil);
    // Leaving now is the friend's late drop.
    expectRefused(await leave(abu.client, gameId), "cutoff_passed");
  });

  it("never counts a handed over booking as a refill", async () => {
    const { clubId, abu, gameId, handoverId } = await offeredClub();
    const dave = await newPlayer(clubId);
    const drop = await book(dave.client, gameId, 6);
    await endFreeTime(db, drop.bookingId);
    must(await leave(dave.client, gameId, true));

    must(await answer(abu.client, handoverId, true));
    const friendBooking = (await activeBookingOf(gameId, abu.personId)) ?? "";
    await endFreeTime(db, friendBooking);
    await settle(db, gameId);

    expect((await bookingRow(db, friendBooking)).counts_as_refill).toBe(false);
    expect(await liveSen(db, drop.bookingId)).toBe(1500);
  });

  it("tells the first player yes", async () => {
    const { clubId, ali, abu, handoverId } = await offeredClub();

    must(await answer(abu.client, handoverId, true));

    const told = await noticesOf(db, clubId, "handover_answered");
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ person_id: ali.personId });
    expect(told[0]?.values.accepted).toBe(true);
  });

  it("keeps the spot with the first player on a no, and tells them", async () => {
    const { clubId, ali, abu, aliBookingId, handoverId } = await offeredClub();

    must(await answer(abu.client, handoverId, false));

    expect(await handoverStatus(handoverId)).toBe("declined");
    expect((await bookingRow(db, aliBookingId)).status).toBe("active");
    const told = await noticesOf(db, clubId, "handover_answered");
    expect(told[0]).toMatchObject({ person_id: ali.personId });
    expect(told[0]?.values.accepted).toBe(false);
  });

  it("refuses an overdue friend and keeps the offer waiting", async () => {
    const club = await offeredClub();
    await oweOldGame(db, { ...club, gameId: club.gameId }, club.abu.personId);

    expectRefused(
      await answer(club.abu.client, club.handoverId, true),
      "payment_overdue",
    );
    expect(await handoverStatus(club.handoverId)).toBe("waiting");
    expect(await noticesOf(db, club.clubId, "handover_answered")).toHaveLength(
      0,
    );
  });

  it("lets only the friend answer", async () => {
    const { clubId, handoverId } = await offeredClub();
    const carl = await newPlayer(clubId);

    expectRefused(
      await answer(carl.client, handoverId, true),
      "handover_ended",
    );
  });

  it("never gives the friend a longer hold than the first player had left", async () => {
    const club = await cancelClub(db);
    await setClubRules(db, club.clubId, { handOverOn: true });
    await db.query(
      "update public.games set payment_timing = 'first', hold_minutes = 30 where id = $1",
      [club.gameId],
    );
    const { bookingId } = await book(club.ali.client, club.gameId, 3);
    const holdUntil = (await bookingRow(db, bookingId)).hold_until;
    must(await offer(club.ali.client, club.gameId, club.abu.personId));

    must(await answer(club.abu.client, await onlyHandover(club.gameId), true));

    const friendBooking =
      (await activeBookingOf(club.gameId, club.abu.personId)) ?? "";
    const friendHold = (await bookingRow(db, friendBooking)).hold_until;
    expect(friendHold).not.toBeNull();
    expect(friendHold?.getTime() ?? 0).toBeLessThanOrEqual(
      holdUntil?.getTime() ?? 0,
    );
  });
});

describe("offers that end by themselves (AC-27)", () => {
  it("ends when the first player leaves", async () => {
    const { ali, gameId, handoverId } = await offeredClub();

    must(await leave(ali.client, gameId));

    expect(await handoverStatus(handoverId)).toBe("ended");
  });

  it("ends when the friend books the game another way", async () => {
    const { abu, gameId, handoverId } = await offeredClub();

    await book(abu.client, gameId, 7);

    expect(await handoverStatus(handoverId)).toBe("ended");
  });

  it("ends when the game is cancelled", async () => {
    const { owner, gameId, handoverId } = await offeredClub();

    must(await cancelGame(owner.client, gameId));

    expect(await handoverStatus(handoverId)).toBe("ended");
  });

  it("ends at kickoff, by the minute sweep", async () => {
    const { gameId, handoverId } = await offeredClub();
    await db.query(
      "update public.games set starts_at = now() - interval '1 minute' where id = $1",
      [gameId],
    );

    await db.query("select app.late_drop_sweep(now())");

    expect(await handoverStatus(handoverId)).toBe("ended");
  });

  it("refuses a yes once the switch is turned off", async () => {
    const { clubId, abu, handoverId } = await offeredClub();
    await setClubRules(db, clubId, { handOverOn: false });

    expectRefused(await answer(abu.client, handoverId, true), "hand_over_off");
  });

  it("gives handover_ended to a friend answering an ended offer", async () => {
    const { ali, abu, gameId, handoverId } = await offeredClub();
    must(await leave(ali.client, gameId));

    expectRefused(await answer(abu.client, handoverId, true), "handover_ended");
  });
});
