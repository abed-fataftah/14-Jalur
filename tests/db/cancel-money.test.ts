import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newPerson } from "./accounts";
import {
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
  cancelGame,
  dropLate,
  endFreeTime,
  liveSen,
  updateGame,
} from "./cancellations";
import { balance, expectRefused, must, pay, rid } from "./fixtures";
import { noticesOf, setQuietNow } from "./notices";
import { sentProof } from "./payments";
import { queueOf } from "./waitlist";

// Spec 0011, milestone 2: a cancelled game settles everyone's money
// (AC-15), a new price for everyone booked (AC-18), free leaving time after
// an edit (AC-19), fewer spots moving the last bookers to the waitlist
// (AC-20), who hears of a change (AC-21) and refunds (AC-22 to AC-24).

const HOUR = 3_600_000;
const db = databaseClient();

beforeAll(async () => {
  await db.connect();
});

afterAll(async () => {
  await db.end();
});

async function kickoffOf(gameId: string): Promise<Date> {
  const result = await db.query<{ starts_at: Date }>(
    "select starts_at from public.games where id = $1",
    [gameId],
  );
  return result.rows[0]?.starts_at ?? new Date(0);
}

describe("a cancelled game settles everyone's money (AC-15)", () => {
  it("turns what a paid player paid into their credit, keeping the booking as a record", async () => {
    const { clubId, owner, ali, gameId } = await cancelClub(db);
    const { bookingId } = await book(ali.client, gameId, 3);
    await pay(clubId, ali.personId, 1500);

    must(await cancelGame(owner.client, gameId));

    expect(await balance(clubId, ali.personId)).toEqual({
      owedSen: 0,
      creditSen: 1500,
    });
    expect((await bookingRow(db, bookingId)).status).toBe("active");
  });

  it("leaves an unpaid player owing nothing", async () => {
    const { clubId, owner, abu, gameId } = await cancelClub(db);
    await book(abu.client, gameId, 4);

    must(await cancelGame(owner.client, gameId));

    expect((await balance(clubId, abu.personId)).owedSen).toBe(0);
  });

  it("reverses a late dropper's charge and tells them how much came back", async () => {
    const { clubId, owner, ali, gameId } = await cancelClub(db);
    const { bookingId } = await book(ali.client, gameId, 3);
    await endFreeTime(db, bookingId);
    await dropLate(ali.client, gameId);
    await pay(clubId, ali.personId, 1500);

    must(await cancelGame(owner.client, gameId));

    expect(await liveSen(db, bookingId)).toBeUndefined();
    const told = (await noticesOf(db, clubId, "game_cancelled")).filter(
      (row) => row.person_id === ali.personId,
    );
    expect(told).toHaveLength(1);
    expect(told[0]?.values.credit_sen).toBe(1500);
  });

  it("leaves no live charge on any booking of the game", async () => {
    const { clubId, owner, ali, abu, gameId } = await cancelClub(db);
    await book(ali.client, gameId, 3);
    const late = await book(abu.client, gameId, 4);
    await endFreeTime(db, late.bookingId);
    await dropLate(abu.client, gameId);
    const carl = await newPlayer(clubId);
    await book(carl.client, gameId, 5);

    must(await cancelGame(owner.client, gameId));

    const live = await db.query<{ n: number }>(
      `select count(*)::int as n from public.bookings b
        where b.game_id = $1 and app.live_charge_id(b.id) is not null`,
      [gameId],
    );
    expect(live.rows[0]?.n).toBe(0);
  });

  it("clears a running hold", async () => {
    const { owner, ali, gameId } = await cancelClub(db);
    await db.query(
      "update public.games set payment_timing = 'first', hold_minutes = 30 where id = $1",
      [gameId],
    );
    const { bookingId } = await book(ali.client, gameId, 3);
    expect((await bookingRow(db, bookingId)).hold_until).not.toBeNull();

    must(await cancelGame(owner.client, gameId));

    expect((await bookingRow(db, bookingId)).hold_until).toBeNull();
  });

  it("turns a receipt approved after the cancel into the sender's credit", async () => {
    const { clubId, owner, abu, gameId } = await cancelClub(db);
    const { bookingId } = await book(abu.client, gameId, 4);
    const { proofId } = await sentProof(abu.client, [
      { kind: "booking", booking_id: bookingId },
    ]);
    must(await cancelGame(owner.client, gameId));
    const proof = await db.query<{ version: number }>(
      "select version from public.payment_proofs where id = $1",
      [proofId],
    );

    must(
      await owner.client.schema("api").rpc("approve_proof", {
        request_id: rid(),
        proof_id: proofId,
        version: proof.rows[0]?.version ?? 0,
        amount_sen: 1500,
      }),
    );

    expect(await balance(clubId, abu.personId)).toEqual({
      owedSen: 0,
      creditSen: 1500,
    });
  });

  it("gives the credit to whoever paid: Ali paid for Abu", async () => {
    const { clubId, owner, ali, abu, gameId } = await cancelClub(db);
    const { bookingId } = await book(abu.client, gameId, 4);
    const { proofId } = await sentProof(ali.client, [
      { kind: "booking", booking_id: bookingId },
    ]);
    const proof = await db.query<{ version: number }>(
      "select version from public.payment_proofs where id = $1",
      [proofId],
    );
    must(
      await owner.client.schema("api").rpc("approve_proof", {
        request_id: rid(),
        proof_id: proofId,
        version: proof.rows[0]?.version ?? 0,
        amount_sen: 1500,
      }),
    );

    must(await cancelGame(owner.client, gameId));

    expect((await balance(clubId, ali.personId)).creditSen).toBe(1500);
    expect((await balance(clubId, abu.personId)).creditSen).toBe(0);
  });
});

describe("a new price for everyone booked (AC-18)", () => {
  it("leaves booked charges alone with new bookings only", async () => {
    const { owner, ali, abu, gameId } = await cancelClub(db);
    const first = await book(ali.client, gameId, 3);

    must(
      await updateGame(db, owner.client, gameId, {
        priceSen: 2000,
        repriceBooked: false,
      }),
    );
    const second = await book(abu.client, gameId, 4);

    expect(await liveSen(db, first.bookingId)).toBe(1500);
    expect(await liveSen(db, second.bookingId)).toBe(2000);
  });

  it("makes a rise extra owed for everyone booked", async () => {
    const { clubId, owner, ali, gameId } = await cancelClub(db);
    const { bookingId } = await book(ali.client, gameId, 3);

    must(
      await updateGame(db, owner.client, gameId, {
        priceSen: 2000,
        repriceBooked: true,
      }),
    );

    expect(await liveSen(db, bookingId)).toBe(2000);
    expect((await balance(clubId, ali.personId)).owedSen).toBe(2000);
  });

  it("makes a drop credit, keeping the money already paid on the charge", async () => {
    const { clubId, owner, ali, gameId } = await cancelClub(db);
    const { bookingId } = await book(ali.client, gameId, 3);
    await pay(clubId, ali.personId, 1500);

    must(
      await updateGame(db, owner.client, gameId, {
        priceSen: 1000,
        repriceBooked: true,
      }),
    );

    expect(await liveSen(db, bookingId)).toBe(1000);
    expect(await balance(clubId, ali.personId)).toEqual({
      owedSen: 0,
      creditSen: 500,
    });
  });

  it("charges a booking on a game that was free", async () => {
    const { owner, ali, gameId } = await cancelClub(db, { priceSen: 0 });
    const { bookingId } = await book(ali.client, gameId, 3);
    expect(await liveSen(db, bookingId)).toBeUndefined();

    must(
      await updateGame(db, owner.client, gameId, {
        priceSen: 1000,
        repriceBooked: true,
      }),
    );

    expect(await liveSen(db, bookingId)).toBe(1000);
  });

  it("keeps the price of a spot that has its own", async () => {
    const { owner, ali, gameId } = await cancelClub(db);
    await db.query(
      "update public.spots set price_sen = 800 where game_id = $1 and slot_no = 3",
      [gameId],
    );
    const { bookingId } = await book(ali.client, gameId, 3);

    must(
      await updateGame(db, owner.client, gameId, {
        priceSen: 2000,
        repriceBooked: true,
      }),
    );

    expect(await liveSen(db, bookingId)).toBe(800);
  });

  it("keeps a late dropper's charge", async () => {
    const { owner, ali, gameId } = await cancelClub(db);
    const { bookingId } = await book(ali.client, gameId, 3);
    await endFreeTime(db, bookingId);
    await dropLate(ali.client, gameId);

    must(
      await updateGame(db, owner.client, gameId, {
        priceSen: 2000,
        repriceBooked: true,
      }),
    );

    expect(await liveSen(db, bookingId)).toBe(1500);
  });

  it("refuses the whole save when a payer is not in the club, naming the player", async () => {
    // The game was free, so the booking needed no payer in the club.
    const { clubId, owner, gameId } = await cancelClub(db, { priceSen: 0 });
    const elsewhere = await clubWithOwner();
    const parent = await newPerson(elsewhere.clubId, { signedIn: false });
    const child = await newPerson(clubId, {
      kind: "managed",
      phone: null,
      responsiblePersonId: parent.personId,
      displayName: "Little Adam",
    });
    const added = must(
      await owner.client.schema("api").rpc("admin_add_booking", {
        request_id: rid(),
        game_id: gameId,
        slot_no: 6,
        person_id: child.personId,
      }),
    ) as { booking_id: string };

    const result = await updateGame(db, owner.client, gameId, {
      priceSen: 2000,
      repriceBooked: true,
    });

    expectRefused(result, "payer_not_a_member");
    expect(result.error?.details ?? "").toContain("Little Adam");
    expect(await liveSen(db, added.booking_id)).toBeUndefined();
  });

  it("refuses a helper with games but not payments", async () => {
    const { clubId, ali, gameId } = await cancelClub(db);
    const { bookingId } = await book(ali.client, gameId, 3);
    const helper = await newHelper(db, clubId, ["games"]);

    const result = await updateGame(db, helper.client, gameId, {
      priceSen: 2000,
      repriceBooked: true,
    });

    expect(result.error).not.toBeNull();
    expect(await liveSen(db, bookingId)).toBe(1500);
  });

  it("starts no pay first hold", async () => {
    const { owner, ali, gameId } = await cancelClub(db);
    const { bookingId } = await book(ali.client, gameId, 3);
    await db.query(
      "update public.games set payment_timing = 'first', hold_minutes = 30 where id = $1",
      [gameId],
    );

    must(
      await updateGame(db, owner.client, gameId, {
        priceSen: 2000,
        repriceBooked: true,
      }),
    );

    expect((await bookingRow(db, bookingId)).hold_until).toBeNull();
  });
});

/**
 * A kickoff 3 to 22 hours from now that the game form takes: a quarter hour
 * from 6:00 AM to 11:45 PM club time.
 */
function startWithinADay(): Date {
  const QUARTER = 15 * 60_000;
  for (let hours = 3; hours <= 22; hours += 1) {
    const at = new Date(
      Math.ceil((Date.now() + hours * HOUR) / QUARTER) * QUARTER,
    );
    const hour = Number(
      at.toLocaleString("en-GB", {
        hour: "2-digit",
        hour12: false,
        timeZone: "Asia/Kuala_Lumpur",
      }),
    );
    if (hour >= 6 && hour <= 23) {
      return at;
    }
  }
  throw new Error("no start time within a day");
}

describe("free leaving time after an edit (AC-19)", () => {
  it("moves it to the new cutoff when the kickoff moves later", async () => {
    const { owner, ali, gameId } = await cancelClub(db);
    const { bookingId } = await book(ali.client, gameId, 3);
    const later = new Date((await kickoffOf(gameId)).getTime() + 24 * HOUR);

    must(await updateGame(db, owner.client, gameId, { startsAt: later }));

    const kickoff = await kickoffOf(gameId);
    expect((await bookingRow(db, bookingId)).free_until.getTime()).toBe(
      kickoff.getTime() - 24 * HOUR,
    );
  });

  it("gives at least 24 hours from now, never past the new kickoff", async () => {
    const { owner, ali, gameId } = await cancelClub(db);
    const { bookingId } = await book(ali.client, gameId, 3);
    const soon = startWithinADay();

    must(await updateGame(db, owner.client, gameId, { startsAt: soon }));

    expect((await bookingRow(db, bookingId)).free_until.getTime()).toBe(
      (await kickoffOf(gameId)).getTime(),
    );
  });

  it("lets a shorter cutoff give more free time", async () => {
    const { owner, ali, gameId } = await cancelClub(db);
    const { bookingId } = await book(ali.client, gameId, 3);

    must(await updateGame(db, owner.client, gameId, { cancelHours: 6 }));

    expect((await bookingRow(db, bookingId)).free_until.getTime()).toBe(
      (await kickoffOf(gameId)).getTime() - 6 * HOUR,
    );
  });

  it("never takes free time away when the cutoff gets longer", async () => {
    const { owner, ali, gameId } = await cancelClub(db);
    const { bookingId } = await book(ali.client, gameId, 3);
    const before = (await bookingRow(db, bookingId)).free_until.getTime();

    must(await updateGame(db, owner.client, gameId, { cancelHours: 48 }));

    expect((await bookingRow(db, bookingId)).free_until.getTime()).toBe(before);
  });
});

/** A 16 place game with every place booked, a minute apart in booking order. */
async function packedGame() {
  const club = await clubWithOwner();
  await setQuietNow(db, club.clubId, true);
  const made = must(
    await club.owner.client.schema("api").rpc("create_game", {
      ...gameArgs(club.fieldId),
      player_limit: 16,
    }),
  ) as { game_id: string };
  const booked = await db.query<{ id: string; person_id: string }>(
    `with seats as (
       select id as spot_id, gen_random_uuid() as person_id, slot_no
         from public.spots where game_id = $2 and status = 'open'
     ), made as (
       insert into public.people (id, full_name)
       select person_id, 'Seat ' || slot_no from seats
     ), joined as (
       insert into public.club_members (club_id, person_id, member_kind, display_name)
       select $1, person_id, 'walk_up', 'Seat ' || slot_no from seats
     )
     insert into public.bookings (club_id, game_id, spot_id, person_id, booked_by_person_id, created_at)
     select $1, $2, spot_id, person_id, $3, now() - make_interval(mins => 100 - slot_no) from seats
     returning id, person_id`,
    [club.clubId, made.game_id, club.owner.personId],
  );
  const order = await db.query<{ id: string; person_id: string }>(
    "select id, person_id from public.bookings where game_id = $1 order by created_at, id",
    [made.game_id],
  );
  expect(booked.rows).toHaveLength(16);
  return { ...club, gameId: made.game_id, order: order.rows };
}

describe("fewer spots (AC-20, AC-21)", () => {
  it("moves the last two to book to the top of the waitlist, earlier booker first", async () => {
    const { owner, gameId, order } = await packedGame();
    const movers = order.slice(-2);

    must(
      await updateGame(db, owner.client, gameId, {
        playerLimit: 14,
        moveBookingIds: movers.map((row) => row.id),
      }),
    );

    for (const mover of movers) {
      expect((await bookingRow(db, mover.id)).status).toBe("removed");
    }
    expect((await queueOf(db, gameId)).slice(0, 2)).toEqual(
      movers.map((row) => row.person_id),
    );
  });

  it("refuses a cut that names nobody", async () => {
    const { owner, gameId } = await packedGame();

    const result = await updateGame(db, owner.client, gameId, {
      playerLimit: 14,
    });

    expectRefused(result, "spots_below_booked");
  });

  it("refuses with booked_changed when the named people are not the last to book", async () => {
    const { owner, gameId, order } = await packedGame();

    const result = await updateGame(db, owner.client, gameId, {
      playerLimit: 14,
      moveBookingIds: order.slice(0, 2).map((row) => row.id),
    });

    expectRefused(result, "booked_changed");
  });

  it("tells the people moved only that they moved", async () => {
    const { clubId, owner, gameId, order } = await packedGame();
    const movers = order.slice(-2);

    must(
      await updateGame(db, owner.client, gameId, {
        playerLimit: 14,
        moveBookingIds: movers.map((row) => row.id),
      }),
    );

    const moved = await noticesOf(db, clubId, "moved_to_waitlist");
    expect(moved.map((row) => row.person_id).sort()).toEqual(
      movers.map((row) => row.person_id).sort(),
    );
    const changed = await noticesOf(db, clubId, "game_changed");
    expect(
      changed.some((row) =>
        movers.some((mover) => mover.person_id === row.person_id),
      ),
    ).toBe(false);
  });

  it("tells booked players of a price change only when it applies to them", async () => {
    const { clubId, owner, ali, abu, gameId } = await cancelClub(db);
    await book(ali.client, gameId, 3);

    must(
      await updateGame(db, owner.client, gameId, {
        priceSen: 2000,
        repriceBooked: false,
      }),
    );
    expect(await noticesOf(db, clubId, "game_changed")).toHaveLength(0);

    await book(abu.client, gameId, 4);
    must(
      await updateGame(db, owner.client, gameId, {
        priceSen: 2500,
        repriceBooked: true,
      }),
    );
    const told = await noticesOf(db, clubId, "game_changed");
    expect(told.map((row) => row.person_id).sort()).toEqual(
      [ali.personId, abu.personId].sort(),
    );
  });
});

/** A club where ali holds credit: 1500 paid in, plus 500 given by hand. */
async function creditClub() {
  const club = await cancelClub(db);
  await pay(club.clubId, club.ali.personId, 1500);
  await pay(club.clubId, club.ali.personId, 500, {
    method: "grant",
    note: "Goodwill",
  });
  return club;
}

function refund(
  client: Awaited<ReturnType<typeof cancelClub>>["owner"]["client"],
  payerPersonId: string,
  amountSen: number,
  options: {
    readonly method?: "transfer" | "cash";
    readonly paidByPersonId?: string;
    readonly requestId?: string;
  } = {},
) {
  return client.schema("api").rpc("record_refund", {
    request_id: options.requestId ?? rid(),
    payer_person_id: payerPersonId,
    method: options.method ?? "transfer",
    amount_sen: amountSen,
    paid_by_person_id: options.paidByPersonId,
  });
}

async function cashHeld(clubId: string, personId: string): Promise<number> {
  const result = await db.query<{ held: number }>(
    "select app.cash_held($1, $2)::int as held",
    [clubId, personId],
  );
  return result.rows[0]?.held ?? 0;
}

describe("refunds (AC-22, AC-23, AC-24)", () => {
  it("pays out real money only, never credit given by hand", async () => {
    const { clubId, owner, ali } = await creditClub();

    expectRefused(
      await refund(owner.client, ali.personId, 1600),
      "not_enough_credit",
    );
    must(await refund(owner.client, ali.personId, 1500));

    expect((await balance(clubId, ali.personId)).creditSen).toBe(500);
  });

  it("tells the player the money was sent", async () => {
    const { clubId, owner, ali } = await creditClub();

    must(await refund(owner.client, ali.personId, 1000));

    const told = await noticesOf(db, clubId, "refund_sent");
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ person_id: ali.personId });
    expect(told[0]?.values).toMatchObject({
      amount_sen: 1000,
      method: "transfer",
    });
  });

  it("records the same request once", async () => {
    const { clubId, owner, ali } = await creditClub();
    const requestId = rid();

    const first = must(
      await refund(owner.client, ali.personId, 1000, { requestId }),
    ) as { payment_id: string };
    const second = must(
      await refund(owner.client, ali.personId, 1000, { requestId }),
    ) as { payment_id: string };

    expect(second.payment_id).toBe(first.payment_id);
    expect((await balance(clubId, ali.personId)).creditSen).toBe(1000);
  });

  it("refuses a helper refunding their own credit", async () => {
    const { clubId } = await cancelClub(db);
    const helper = await newHelper(db, clubId, ["payments"]);
    await pay(clubId, helper.personId, 1500);

    expectRefused(
      await refund(helper.client, helper.personId, 1000),
      "own_payment_not_allowed",
    );
  });

  it("refuses a transfer refund from a helper with only the cash power", async () => {
    const { clubId, ali } = await creditClub();
    const helper = await newHelper(db, clubId, ["cash"]);

    expectRefused(
      await refund(helper.client, ali.personId, 1000),
      "not_allowed",
    );
  });

  it("lets a cash helper hand back what they hold, never more", async () => {
    const { clubId, ali, abu } = await creditClub();
    const helper = await newHelper(db, clubId, ["cash"]);
    await pay(clubId, abu.personId, 1000, {
      method: "cash",
      receivedByPersonId: helper.personId,
    });

    expectRefused(
      await refund(helper.client, ali.personId, 1100, { method: "cash" }),
      "more_than_held",
    );
    must(await refund(helper.client, ali.personId, 1000, { method: "cash" }));

    expect(await cashHeld(clubId, helper.personId)).toBe(0);
  });

  it("lets the owner hand back cash they do not hold", async () => {
    const { clubId, owner, ali } = await creditClub();

    must(await refund(owner.client, ali.personId, 1500, { method: "cash" }));

    expect(await cashHeld(clubId, owner.personId)).toBe(-1500);
  });

  it("counts only real unused money as refundable (AC-24)", async () => {
    const { clubId, ali } = await creditClub();

    const result = await db.query<{ sen: number }>(
      "select app.refundable_sen($1, $2)::int as sen",
      [clubId, ali.personId],
    );

    expect(result.rows[0]?.sen).toBe(1500);
  });
});
