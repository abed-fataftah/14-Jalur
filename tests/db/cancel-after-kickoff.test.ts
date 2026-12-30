import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Client } from "./accounts";
import {
  book,
  databaseClient,
  newHelper,
  newOwnerGame,
  newPlayer,
} from "./activity";
import {
  bookingRow,
  cancelClub,
  dropLate,
  endFreeTime,
  kickoffIn,
  liveSen,
  stop,
  versionOf,
} from "./cancellations";
import { balance, expectRefused, must, pay, rid } from "./fixtures";
import { noticesOf } from "./notices";

// Spec 0011, milestone 3: after kickoff. No show marks (AC-10, AC-11), let
// off (AC-12), the player record (AC-13, AC-14) and stopping a game
// (AC-16, AC-17). A game "starts" by moving its kickoff into the past.

const DAY_MINUTES = 24 * 60;
const db = databaseClient();

beforeAll(async () => {
  await db.connect();
});

afterAll(async () => {
  await db.end();
});

function markNoShow(client: Client, bookingId: string, stillOwes = true) {
  return client.schema("api").rpc("mark_no_show", {
    request_id: rid(),
    booking_id: bookingId,
    still_owes: stillOwes,
  });
}

function clearNoShow(client: Client, bookingId: string) {
  return client.schema("api").rpc("clear_no_show", {
    request_id: rid(),
    booking_id: bookingId,
  });
}

function letOff(client: Client, bookingId: string, reason = "Rain") {
  return client.schema("api").rpc("let_off", {
    request_id: rid(),
    booking_id: bookingId,
    reason,
  });
}

/** A game that kicked off 30 minutes ago, with ali and abu booked. */
async function startedGame() {
  const club = await cancelClub(db);
  const aliBooking = await book(club.ali.client, club.gameId, 3);
  const abuBooking = await book(club.abu.client, club.gameId, 4);
  await kickoffIn(db, club.gameId, -30);
  return {
    ...club,
    aliBookingId: aliBooking.bookingId,
    abuBookingId: abuBooking.bookingId,
  };
}

describe("no show marks (AC-10)", () => {
  it("refuses a mark before kickoff", async () => {
    const { owner, ali, gameId } = await cancelClub(db);
    const { bookingId } = await book(ali.client, gameId, 3);

    expectRefused(
      await markNoShow(owner.client, bookingId),
      "game_not_started",
    );
  });

  it("refuses Remove from kickoff", async () => {
    const { owner, aliBookingId } = await startedGame();

    const result = await owner.client
      .schema("api")
      .rpc("admin_remove_booking", {
        request_id: rid(),
        booking_id: aliBookingId,
      });

    expectRefused(result, "game_started");
  });

  it("marks a no show who keeps the full charge", async () => {
    const { owner, aliBookingId } = await startedGame();

    must(await markNoShow(owner.client, aliBookingId));

    const booking = await bookingRow(db, aliBookingId);
    expect(booking.no_show_at).not.toBeNull();
    expect(booking.status).toBe("active");
    expect(await liveSen(db, aliBookingId)).toBe(1500);
  });

  it("takes a mark off, changing nothing about money", async () => {
    const { owner, aliBookingId } = await startedGame();
    must(await markNoShow(owner.client, aliBookingId));

    must(await clearNoShow(owner.client, aliBookingId));

    expect((await bookingRow(db, aliBookingId)).no_show_at).toBeNull();
    expect(await liveSen(db, aliBookingId)).toBe(1500);
  });

  it("lets a helper with bookings mark others, never themself", async () => {
    const { clubId, owner, gameId, aliBookingId } = await startedGame();
    const helper = await newHelper(db, clubId, ["bookings"]);
    await kickoffIn(db, gameId, 60);
    const own = await book(helper.client, gameId, 5);
    await kickoffIn(db, gameId, -30);

    must(await markNoShow(helper.client, aliBookingId));
    expectRefused(
      await markNoShow(helper.client, own.bookingId),
      "own_mark_not_allowed",
    );
    // The owner may mark the helper.
    must(await markNoShow(owner.client, own.bookingId));
  });

  it("refuses a helper with no bookings power", async () => {
    const { clubId, aliBookingId } = await startedGame();
    const helper = await newHelper(db, clubId, ["payments"]);

    const result = await markNoShow(helper.client, aliBookingId);

    expect(result.error).not.toBeNull();
    expect((await bookingRow(db, aliBookingId)).no_show_at).toBeNull();
  });

  it("closes marking 7 days after kickoff", async () => {
    const { owner, gameId, aliBookingId } = await startedGame();
    await kickoffIn(db, gameId, -8 * DAY_MINUTES);

    expectRefused(
      await markNoShow(owner.client, aliBookingId),
      "mark_window_closed",
    );
  });
});

describe("what a no show owes (AC-11)", () => {
  it("lets them off with still owes off, turning paid money into credit", async () => {
    const { clubId, owner, ali, aliBookingId } = await startedGame();
    await pay(clubId, ali.personId, 1500);

    must(await markNoShow(owner.client, aliBookingId, false));

    expect(await liveSen(db, aliBookingId)).toBeUndefined();
    expect(await balance(clubId, ali.personId)).toEqual({
      owedSen: 0,
      creditSen: 1500,
    });
  });

  it("puts the charge back with the payment on it when that mark is cleared", async () => {
    const { clubId, owner, ali, aliBookingId } = await startedGame();
    await pay(clubId, ali.personId, 1500);
    must(await markNoShow(owner.client, aliBookingId, false));

    must(await clearNoShow(owner.client, aliBookingId));

    expect(await liveSen(db, aliBookingId)).toBe(1500);
    expect(await balance(clubId, ali.personId)).toEqual({
      owedSen: 0,
      creditSen: 0,
    });
  });

  it("needs payments over the person to switch still owes off", async () => {
    const { clubId, aliBookingId } = await startedGame();
    const helper = await newHelper(db, clubId, ["bookings"]);

    const result = await markNoShow(helper.client, aliBookingId, false);

    expect(result.error).not.toBeNull();
    expect(await liveSen(db, aliBookingId)).toBe(1500);
  });

  it("never puts back a charge that was let off separately", async () => {
    const { owner, aliBookingId } = await startedGame();
    must(await markNoShow(owner.client, aliBookingId, true));
    must(await letOff(owner.client, aliBookingId));

    must(await clearNoShow(owner.client, aliBookingId));

    expect(await liveSen(db, aliBookingId)).toBeUndefined();
  });
});

describe("let off (AC-12)", () => {
  /** A club where ali dropped late before kickoff. */
  async function lateDrop() {
    const club = await cancelClub(db);
    const { bookingId } = await book(club.ali.client, club.gameId, 3);
    await endFreeTime(db, bookingId);
    await dropLate(club.ali.client, club.gameId);
    return { ...club, dropId: bookingId };
  }

  it("reverses a late dropper's charge and keeps the amount", async () => {
    const { owner, dropId } = await lateDrop();

    must(await letOff(owner.client, dropId, "Family emergency"));

    expect(await liveSen(db, dropId)).toBeUndefined();
    expect((await bookingRow(db, dropId)).let_off_sen).toBe(1500);
  });

  it("needs a reason of 1 to 200 characters", async () => {
    const { owner, dropId } = await lateDrop();

    expectRefused(await letOff(owner.client, dropId, "  "), "reason_required");
    expectRefused(
      await letOff(owner.client, dropId, "a".repeat(201)),
      "invalid_input",
    );
    expect(await liveSen(db, dropId)).toBe(1500);
  });

  it("refuses someone who owes nothing", async () => {
    const { owner, dropId } = await lateDrop();
    must(await letOff(owner.client, dropId));

    expectRefused(await letOff(owner.client, dropId), "nothing_owed");
  });

  it("refuses a booking that is neither a late drop nor a no show", async () => {
    const { owner, aliBookingId } = await startedGame();

    expectRefused(
      await letOff(owner.client, aliBookingId),
      "booking_not_found",
    );
  });

  it("refuses a helper letting off their own late drop", async () => {
    const club = await cancelClub(db);
    const helper = await newHelper(db, club.clubId, ["payments"]);
    const { bookingId } = await book(helper.client, club.gameId, 5);
    await endFreeTime(db, bookingId);
    await dropLate(helper.client, club.gameId);

    expectRefused(
      await letOff(helper.client, bookingId),
      "own_payment_not_allowed",
    );
  });

  it("refuses a helper with bookings but not payments", async () => {
    const { clubId, dropId } = await lateDrop();
    const helper = await newHelper(db, clubId, ["bookings"]);

    expectRefused(await letOff(helper.client, dropId), "not_allowed");
  });

  it("still works more than 7 days after kickoff", async () => {
    const { owner, gameId, dropId } = await lateDrop();
    await kickoffIn(db, gameId, -8 * DAY_MINUTES);

    must(await letOff(owner.client, dropId));

    expect(await liveSen(db, dropId)).toBeUndefined();
  });

  it("is never charged again by a later stop", async () => {
    const { owner, gameId, dropId } = await lateDrop();
    must(await letOff(owner.client, dropId));
    await kickoffIn(db, gameId, -30);

    must(await stop(db, owner.client, gameId, 500));

    expect(await liveSen(db, dropId)).toBeUndefined();
  });
});

type RecordList = {
  readonly recent: number;
  readonly all: number;
  readonly games: readonly {
    readonly game_id: string;
    readonly refilled?: boolean;
    readonly let_off?: boolean;
    readonly still_open?: boolean;
  }[];
};
type PlayerRecord = {
  readonly lists: Record<
    "no_shows" | "late_drops" | "late_payments" | "played",
    RecordList
  >;
};

describe("the player record (AC-13, AC-14)", () => {
  /** Ali: a no show in one game, a late drop in another, an unpaid old game. */
  async function recordClub() {
    const club = await startedGame();
    must(await markNoShow(club.owner.client, club.aliBookingId));
    const lateGame = await newOwnerGame(club.owner.client, club.fieldId);
    const late = await book(club.ali.client, lateGame, 3);
    await endFreeTime(db, late.bookingId);
    await dropLate(club.ali.client, lateGame);
    const oldGame = await newOwnerGame(club.owner.client, club.fieldId);
    await book(club.ali.client, oldGame, 3);
    await kickoffIn(db, oldGame, -10 * DAY_MINUTES);
    return { ...club, lateGame, oldGame };
  }

  it("shows the owner each list with the games behind it", async () => {
    const { owner, ali, gameId, lateGame, oldGame } = await recordClub();

    const record = must(
      await owner.client
        .schema("api")
        .rpc("player_record", { member_id: ali.memberId }),
    ) as unknown as PlayerRecord;

    expect(record.lists.no_shows.all).toBe(1);
    expect(record.lists.no_shows.games[0]?.game_id).toBe(gameId);
    expect(record.lists.late_drops.games.map((g) => g.game_id)).toEqual([
      lateGame,
    ]);
    expect(record.lists.late_payments.games).toEqual([
      expect.objectContaining({ game_id: oldGame, still_open: true }),
    ]);
    expect(record.lists.played.games.map((g) => g.game_id)).toEqual([oldGame]);
  });

  it("counts a cancelled game for nothing", async () => {
    const { owner, ali, gameId, aliBookingId } = await recordClub();
    await db.query(
      "update public.games set status = 'cancelled' where id = $1",
      [gameId],
    );

    const record = must(
      await owner.client
        .schema("api")
        .rpc("player_record", { member_id: ali.memberId }),
    ) as unknown as PlayerRecord;

    expect(record.lists.no_shows.all).toBe(0);
    expect(aliBookingId).toBeTruthy();
  });

  it("lets a helper with bookings read it, and refuses one without", async () => {
    const { clubId, ali } = await recordClub();
    const bookings = await newHelper(db, clubId, ["bookings"]);
    const payments = await newHelper(db, clubId, ["payments"]);

    must(
      await bookings.client
        .schema("api")
        .rpc("player_record", { member_id: ali.memberId }),
    );
    const refused = await payments.client
      .schema("api")
      .rpc("player_record", { member_id: ali.memberId });

    expect(refused.error).not.toBeNull();
  });

  it("shows a player their own record and nobody else's", async () => {
    const { ali, abu } = await recordClub();

    const own = must(
      await ali.client.schema("api").rpc("my_record", {}),
    ) as unknown as PlayerRecord;
    const other = await ali.client
      .schema("api")
      .rpc("player_record", { member_id: abu.memberId });

    expect(own.lists.no_shows.all).toBe(1);
    expect(other.error).not.toBeNull();
  });

  it("tags a refilled or let off late drop", async () => {
    const { owner, ali, lateGame } = await recordClub();
    const drop = await db.query<{ id: string }>(
      "select id from public.bookings where game_id = $1 and person_id = $2",
      [lateGame, ali.personId],
    );
    must(await letOff(owner.client, drop.rows[0]?.id ?? ""));

    const record = must(
      await owner.client
        .schema("api")
        .rpc("player_record", { member_id: ali.memberId }),
    ) as unknown as PlayerRecord;

    expect(record.lists.late_drops.games[0]?.let_off).toBe(true);
  });
});

describe("stopping a game (AC-16)", () => {
  /** Paid ali, unpaid abu, no show carl and late dropper dave, then kickoff. */
  async function mixedGame() {
    const club = await cancelClub(db);
    const carl = await newPlayer(club.clubId);
    const dave = await newPlayer(club.clubId);
    const ali = await book(club.ali.client, club.gameId, 3);
    const abu = await book(club.abu.client, club.gameId, 4);
    const carlBooking = await book(carl.client, club.gameId, 5);
    const daveBooking = await book(dave.client, club.gameId, 6);
    await pay(club.clubId, club.ali.personId, 1500);
    await endFreeTime(db, daveBooking.bookingId);
    await dropLate(dave.client, club.gameId);
    await kickoffIn(db, club.gameId, -30);
    must(await markNoShow(club.owner.client, carlBooking.bookingId));
    return {
      ...club,
      carl,
      dave,
      ids: [
        ali.bookingId,
        abu.bookingId,
        carlBooking.bookingId,
        daveBooking.bookingId,
      ],
    };
  }

  it("drops every charge above the price to it, the rest becoming credit", async () => {
    const { clubId, owner, ali, gameId, ids } = await mixedGame();

    const stopped = must(await stop(db, owner.client, gameId, 500)) as {
      changed_count: number;
    };

    expect(stopped.changed_count).toBe(4);
    for (const id of ids) {
      expect(await liveSen(db, id)).toBe(500);
    }
    expect(await balance(clubId, ali.personId)).toEqual({
      owedSen: 0,
      creditSen: 1000,
    });
  });

  it("tells each person whose charge changed", async () => {
    const { clubId, owner, ali, abu, carl, dave, gameId } = await mixedGame();

    must(await stop(db, owner.client, gameId, 500));

    const told = await noticesOf(db, clubId, "game_stopped");
    expect(told.map((row) => row.person_id).sort()).toEqual(
      [ali.personId, abu.personId, carl.personId, dave.personId].sort(),
    );
    const aliNotice = told.find((row) => row.person_id === ali.personId);
    expect(aliNotice?.values).toMatchObject({
      price_sen: 500,
      credit_sen: 1000,
    });
  });

  it("refuses a price above the game price", async () => {
    const { owner, gameId } = await mixedGame();

    expectRefused(await stop(db, owner.client, gameId, 1501), "invalid_amount");
  });

  it("refuses a game that has not started, or started more than 7 days ago", async () => {
    const club = await cancelClub(db);
    expectRefused(
      await stop(db, club.owner.client, club.gameId, 500),
      "game_not_started",
    );

    await kickoffIn(db, club.gameId, -8 * DAY_MINUTES);
    expectRefused(
      await stop(db, club.owner.client, club.gameId, 500),
      "mark_window_closed",
    );
  });

  it("refuses a save from a window that saw an older version", async () => {
    const { owner, gameId } = await mixedGame();
    const seen = await versionOf(db, gameId);
    must(await stop(db, owner.client, gameId, 600));

    const stale = await owner.client.schema("api").rpc("stop_game", {
      request_id: rid(),
      game_id: gameId,
      expected_version: seen,
      price_sen: 500,
    });

    expectRefused(stale, "game_changed");
  });

  it("refuses a helper with games but not payments, and lets one with both", async () => {
    const { clubId, gameId } = await mixedGame();
    const gamesOnly = await newHelper(db, clubId, ["games"]);
    const both = await newHelper(db, clubId, ["games", "payments"]);

    expectRefused(await stop(db, gamesOnly.client, gameId, 500), "not_allowed");
    must(await stop(db, both.client, gameId, 500));
  });
});

describe("saving another stop price (AC-17)", () => {
  it("works every charge out again from before the first stop", async () => {
    const club = await cancelClub(db);
    const ali = await book(club.ali.client, club.gameId, 3);
    const abu = await book(club.abu.client, club.gameId, 4);
    await pay(club.clubId, club.ali.personId, 1500);
    await kickoffIn(db, club.gameId, -30);
    must(await stop(db, club.owner.client, club.gameId, 100));

    must(await stop(db, club.owner.client, club.gameId, 1000));

    expect(await liveSen(db, ali.bookingId)).toBe(1000);
    expect(await liveSen(db, abu.bookingId)).toBe(1000);
    // Ali's credit paid the rise.
    expect(await balance(club.clubId, club.ali.personId)).toEqual({
      owedSen: 0,
      creditSen: 500,
    });
  });

  it("charges a walk up added after the stop the lower price", async () => {
    const club = await cancelClub(db);
    await book(club.ali.client, club.gameId, 3);
    await kickoffIn(db, club.gameId, -30);
    must(await stop(db, club.owner.client, club.gameId, 1000));

    const added = must(
      await club.owner.client.schema("api").rpc("admin_add_booking", {
        request_id: rid(),
        game_id: club.gameId,
        slot_no: 7,
        walk_up_name: "Late Walk Up",
      }),
    ) as { booking_id: string };

    expect(await liveSen(db, added.booking_id)).toBe(1000);
  });

  it("keeps someone let off let off", async () => {
    const club = await cancelClub(db);
    const ali = await book(club.ali.client, club.gameId, 3);
    await kickoffIn(db, club.gameId, -30);
    must(await markNoShow(club.owner.client, ali.bookingId, false));
    must(await stop(db, club.owner.client, club.gameId, 500));

    must(await stop(db, club.owner.client, club.gameId, 1200));

    expect(await liveSen(db, ali.bookingId)).toBeUndefined();
  });
});
