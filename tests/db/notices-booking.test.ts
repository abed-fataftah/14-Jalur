import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newPerson, newSignedInPerson } from "./accounts";
import {
  adminRemove,
  book,
  clubWithGame,
  clubWithOwner,
  databaseClient,
  newOwnerGame,
  newPlayer,
  undo,
} from "./activity";
import { must, pay, rid } from "./fixtures";
import {
  editGame,
  hushOtherClubs,
  jobsOf,
  moveKickoff,
  noticesOf,
  onlyNotice,
  rolledBack,
  setQuietNow,
  sweepAt,
} from "./notices";

// Spec 0009: the notices booking and game events make (AC-1 to AC-6), quiet
// hours (AC-14), routing (AC-15) and one notice per event (AC-24). Events go
// through the api wrappers. Every club is put in quiet hours first, so its
// notices stay waiting and the minute tick never sends one mid test.

const HOUR = 3_600_000;
const db = databaseClient();

beforeAll(async () => {
  await db.connect();
});

afterAll(async () => {
  await db.end();
});

/** A quiet club with an owner, a game and a signed in player. */
async function quietClub(options: { readonly priceSen?: number } = {}) {
  const club = await clubWithGame(options);
  await setQuietNow(db, club.clubId, true);
  const player = await newPlayer(club.clubId);
  return { ...club, player };
}

/** Adds a person or a walk up as the admin, through the wrapper. */
async function adminAdd(
  client: Awaited<ReturnType<typeof quietClub>>["owner"]["client"],
  gameId: string,
  slot: number,
  who: { readonly personId?: string; readonly walkUpName?: string },
): Promise<string> {
  const data = must(
    await client.schema("api").rpc("admin_add_booking", {
      request_id: rid(),
      game_id: gameId,
      slot_no: slot,
      person_id: who.personId,
      walk_up_name: who.walkUpName,
    }),
  ) as { booking_id: string };
  return data.booking_id;
}

/** Moves a booking as the admin; swaps when the holder is named. */
async function adminMove(
  client: Awaited<ReturnType<typeof quietClub>>["owner"]["client"],
  bookingId: string,
  slot: number,
  holderBookingId?: string,
): Promise<string> {
  const data = must(
    await client.schema("api").rpc("admin_move_booking", {
      request_id: rid(),
      booking_id: bookingId,
      slot_no: slot,
      expected_holder_booking_id: holderBookingId,
    }),
  ) as { activity_id: string };
  return data.activity_id;
}

async function cancel(
  client: Awaited<ReturnType<typeof quietClub>>["owner"]["client"],
  gameId: string,
) {
  must(
    await client.schema("api").rpc("cancel_game", {
      request_id: rid(),
      game_id: gameId,
      stop_series: false,
    }),
  );
}

describe("booking received (AC-1, AC-24)", () => {
  it("writes one notice and one send job for a booking, tied to its activity row", async () => {
    const { clubId, gameId, player } = await quietClub();

    const { bookingId, activityId } = await book(player.client, gameId, 3);

    const notice = await onlyNotice(db, clubId, "booking_received");
    expect(notice).toMatchObject({
      person_id: player.personId,
      about_person_id: null,
      game_id: gameId,
      booking_id: bookingId,
      activity_id: activityId,
      dedupe_key: `booking_received:${bookingId}`,
      whatsapp_status: "waiting",
      urgent: false,
    });
    expect(notice.values).toMatchObject({
      price_sen: 1500,
      slot_no: 3,
      booked_by_admin: false,
      payable: true,
      hold_until: null,
    });
    const jobs = await jobsOf(db, notice.id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ status: "due", runner: "app" });
    expect(jobs[0]?.due_at).toEqual(notice.send_after);
  });

  it("leaves no notice and no job when the booking rolls back", async () => {
    const { clubId, gameId, player } = await quietClub();

    const inside = await rolledBack(db, async () => {
      await db.query(
        "select app.book_spot(row('person', $1)::app.actor, $2, $3, 2)",
        [player.personId, rid(), gameId],
      );
      return noticesOf(db, clubId);
    });

    expect(inside).toHaveLength(1);
    expect(await noticesOf(db, clubId)).toHaveLength(0);
    expect(await jobsOf(db, inside[0]?.id ?? "")).toHaveLength(0);
  });

  it("adds nothing when the same booking is announced again", async () => {
    const { clubId, gameId, player } = await quietClub();
    const { bookingId, activityId } = await book(player.client, gameId, 3);

    const again = await db.query<{ id: string | null }>(
      "select app.notify_booking_received(row('person', $1)::app.actor, $2, $3) as id",
      [player.personId, bookingId, activityId],
    );

    expect(again.rows[0]?.id).toBeNull();
    expect(await noticesOf(db, clubId)).toHaveLength(1);
  });

  it("carries no pay part for a free game", async () => {
    const { clubId, gameId, player } = await quietClub({ priceSen: 0 });

    await book(player.client, gameId, 3);

    const notice = await onlyNotice(db, clubId, "booking_received");
    expect(notice.values).toMatchObject({ price_sen: 0, payable: false });
  });

  it("carries no pay part when credit covers the booking", async () => {
    const { clubId, gameId, player } = await quietClub();
    await pay(clubId, player.personId, 2000);

    await book(player.client, gameId, 3);

    const notice = await onlyNotice(db, clubId, "booking_received");
    expect(notice.values).toMatchObject({ price_sen: 1500, payable: false });
  });

  it("uses the spot's own price when it has one", async () => {
    const { clubId, gameId, player } = await quietClub();
    await db.query(
      "update public.spots set price_sen = 900 where game_id = $1 and slot_no = 3",
      [gameId],
    );

    await book(player.client, gameId, 3);

    const notice = await onlyNotice(db, clubId, "booking_received");
    expect(notice.values).toMatchObject({ price_sen: 900 });
  });

  it("names the hold end on a pay first game", async () => {
    const { clubId, gameId, player } = await quietClub();
    await db.query(
      "update public.games set payment_timing = 'first', hold_minutes = 30 where id = $1",
      [gameId],
    );

    const { bookingId } = await book(player.client, gameId, 3);

    const notice = await onlyNotice(db, clubId, "booking_received");
    const hold = await db.query<{ hold_until: Date }>(
      "select hold_until from public.bookings where id = $1",
      [bookingId],
    );
    expect(new Date(String(notice.values.hold_until))).toEqual(
      hold.rows[0]?.hold_until,
    );
  });

  it("tells a player an admin added them", async () => {
    const { clubId, owner, gameId, player } = await quietClub();

    await adminAdd(owner.client, gameId, 4, { personId: player.personId });

    const notice = await onlyNotice(db, clubId, "booking_received");
    expect(notice.person_id).toBe(player.personId);
    expect(notice.values).toMatchObject({ booked_by_admin: true });
  });

  it("sends nothing when a player moves or leaves by themselves", async () => {
    const { clubId, gameId, player } = await quietClub();
    await book(player.client, gameId, 3);

    must(
      await player.client.schema("api").rpc("move_my_booking", {
        request_id: rid(),
        game_id: gameId,
        slot_no: 5,
      }),
    );
    must(
      await player.client
        .schema("api")
        .rpc("leave_game", { request_id: rid(), game_id: gameId }),
    );

    const kinds = (await noticesOf(db, clubId)).map((row) => row.kind);
    expect(kinds).toEqual(["booking_received"]);
  });

  it("keeps the field name the notice was made with", async () => {
    const { clubId, fieldId, gameId, player } = await quietClub();
    await book(player.client, gameId, 3);
    const before = await onlyNotice(db, clubId, "booking_received");

    await db.query("update public.fields set name = 'Renamed' where id = $1", [
      fieldId,
    ]);

    const after = await onlyNotice(db, clubId, "booking_received");
    expect(after.values.field_name).toBe(before.values.field_name);
    expect(after.values.field_name).not.toBe("Renamed");
  });
});

describe("admin moves, removals and their undos (AC-2)", () => {
  it("tells a moved player both spots, and again when the move is undone", async () => {
    const { clubId, owner, gameId, player } = await quietClub();
    const { bookingId } = await book(player.client, gameId, 3);

    const activityId = await adminMove(owner.client, bookingId, 5);

    const moved = await onlyNotice(db, clubId, "booking_moved");
    expect(moved).toMatchObject({
      person_id: player.personId,
      activity_id: activityId,
      dedupe_key: `booking_moved:${activityId}:${player.personId}`,
    });
    expect(moved.values).toMatchObject({ from_slot_no: 3, to_slot_no: 5 });

    must(await undo(owner.client, activityId));

    const both = await noticesOf(db, clubId, "booking_moved");
    expect(both).toHaveLength(2);
    expect(both[1]?.values).toMatchObject({ from_slot_no: 5, to_slot_no: 3 });
  });

  it("tells both players of a swap their own old and new spot", async () => {
    const { clubId, owner, gameId, player } = await quietClub();
    const other = await newPlayer(clubId);
    const first = await book(player.client, gameId, 3);
    const second = await book(other.client, gameId, 6);

    await adminMove(owner.client, first.bookingId, 6, second.bookingId);

    const moved = await noticesOf(db, clubId, "booking_moved");
    const spots = Object.fromEntries(
      moved.map((row) => [
        row.person_id,
        [row.values.from_slot_no, row.values.to_slot_no],
      ]),
    );
    expect(spots).toEqual({
      [player.personId]: [3, 6],
      [other.personId]: [6, 3],
    });
  });

  it("tells a removed player, and books them again when it is undone", async () => {
    const { clubId, owner, gameId, player } = await quietClub();
    const { bookingId } = await book(player.client, gameId, 3);

    const activityId = await adminRemove(owner.client, bookingId);

    const removed = await onlyNotice(db, clubId, "booking_removed");
    expect(removed).toMatchObject({
      person_id: player.personId,
      dedupe_key: `booking_removed:${bookingId}`,
    });

    must(await undo(owner.client, activityId));

    const received = await noticesOf(db, clubId, "booking_received");
    expect(received).toHaveLength(2);
    expect(received[1]?.values).toMatchObject({ booked_by_admin: true });
  });

  it("tells the player when an admin undoes their booking", async () => {
    const { clubId, owner, gameId, player } = await quietClub();
    const { activityId } = await book(player.client, gameId, 3);

    must(await undo(owner.client, activityId));

    const removed = await onlyNotice(db, clubId, "booking_removed");
    expect(removed.person_id).toBe(player.personId);
  });
});

describe("game changed, gathered for 10 minutes (AC-3)", () => {
  it("puts several edits in one notice with the first before and the last after", async () => {
    const { clubId, owner, gameId, player } = await quietClub();
    await setQuietNow(db, clubId, false);
    await book(player.client, gameId, 3);
    const kickoff = (await onlyNotice(db, clubId, "booking_received")).values
      .starts_at as string;
    const later = new Date(Date.parse(kickoff) + HOUR);

    const firstEdit = await editGame(db, owner.client, gameId, {
      startsAt: later,
    });
    await editGame(db, owner.client, gameId, { priceSen: 2000 });

    const notice = await onlyNotice(db, clubId, "game_changed");
    expect(notice.dedupe_key).toBe(
      `game_changed:${gameId}:${player.personId}:${firstEdit}`,
    );
    const before = notice.values.before as Record<string, unknown>;
    const after = notice.values.after as Record<string, unknown>;
    expect(Object.keys(before).sort()).toEqual(["price_sen", "starts_at"]);
    expect(Date.parse(String(before.starts_at))).toBe(Date.parse(kickoff));
    expect(Date.parse(String(after.starts_at))).toBe(later.getTime());
    expect([before.price_sen, after.price_sen]).toEqual([1500, 2000]);
    expect(notice.send_after.getTime() - notice.created_at.getTime()).toBe(
      10 * 60_000,
    );
  });

  it("is not needed any more once the edits go back to how it was", async () => {
    const { clubId, owner, gameId, player } = await quietClub();
    await book(player.client, gameId, 3);
    const kickoff = (await onlyNotice(db, clubId, "booking_received")).values
      .starts_at as string;

    await editGame(db, owner.client, gameId, {
      startsAt: new Date(Date.parse(kickoff) + HOUR),
      priceSen: 2000,
    });
    await editGame(db, owner.client, gameId, {
      startsAt: new Date(kickoff),
      priceSen: 1500,
    });

    const notice = await onlyNotice(db, clubId, "game_changed");
    expect(notice.whatsapp_status).toBe("not_needed");
  });

  it("says nothing about a new name or player limit", async () => {
    const { clubId, owner, gameId, player } = await quietClub();
    await book(player.client, gameId, 3);

    await editGame(db, owner.client, gameId, {
      name: "Friday lights",
      playerLimit: 16,
    });

    expect(await noticesOf(db, clubId, "game_changed")).toHaveLength(0);
  });

  it("is not sent to a player whose booking ended before the send", async () => {
    const { clubId, owner, gameId, player } = await quietClub();
    await book(player.client, gameId, 3);
    await editGame(db, owner.client, gameId, { priceSen: 2000 });
    must(
      await player.client
        .schema("api")
        .rpc("leave_game", { request_id: rid(), game_id: gameId }),
    );
    const notice = await onlyNotice(db, clubId, "game_changed");

    const prepared = await db.query(
      "select app.prepare_notice(app.system_actor(), $1) as data",
      [notice.id],
    );

    expect(prepared.rows[0]?.data).toBeNull();
    expect((await onlyNotice(db, clubId, "game_changed")).whatsapp_status).toBe(
      "not_needed",
    );
  });

  it("goes at once when the new kickoff is within 12 hours", async () => {
    const { clubId, owner, gameId, player } = await quietClub();
    await book(player.client, gameId, 3);
    await editGame(db, owner.client, gameId, { priceSen: 2000 });
    const held = await onlyNotice(db, clubId, "game_changed");
    expect(held.urgent).toBe(false);
    // Kickoffs sit on a quarter hour.
    const quarter = 15 * 60_000;
    const soon = new Date(
      Math.ceil((Date.now() + 8 * HOUR) / quarter) * quarter,
    );

    await editGame(db, owner.client, gameId, { startsAt: soon });

    const notice = await onlyNotice(db, clubId, "game_changed");
    expect(notice.urgent).toBe(true);
    expect(notice.send_after.getTime()).toBeLessThanOrEqual(Date.now() + 5000);
    const jobs = await jobsOf(db, notice.id);
    expect(jobs[0]?.due_at).toEqual(notice.send_after);
  });
});

describe("game cancelled (AC-4)", () => {
  it("tells every booked player and replaces what was still waiting, except hold expired", async () => {
    const { clubId, owner, gameId, player } = await quietClub();
    const { bookingId } = await book(player.client, gameId, 3);
    await editGame(db, owner.client, gameId, { priceSen: 2000 });
    await db.query(
      `select app.notify(app.system_actor(), $1, 'hold_expired', $2, $3, $4::uuid, null, null,
              jsonb_build_object('starts_at', now(), 'field_name', 'Field'),
              'hold_expired:' || $4::uuid::text, false)`,
      [clubId, player.personId, gameId, bookingId],
    );

    await cancel(owner.client, gameId);

    const status = Object.fromEntries(
      (await noticesOf(db, clubId)).map((row) => [
        row.kind,
        row.whatsapp_status,
      ]),
    );
    expect(status).toEqual({
      booking_received: "replaced",
      game_changed: "replaced",
      hold_expired: "waiting",
      game_cancelled: "waiting",
    });
  });

  // Spec 0011 AC-15: the parent holds no booking, so their total once rode
  // on no notice at all.
  it("tells a parent who paid for two children the total once, on their own notice", async () => {
    const { clubId, owner, gameId, player } = await quietClub({
      priceSen: 1500,
    });
    const children = [
      await newPerson(clubId, {
        kind: "managed",
        phone: null,
        responsiblePersonId: player.personId,
      }),
      await newPerson(clubId, {
        kind: "managed",
        phone: null,
        responsiblePersonId: player.personId,
      }),
    ];
    await adminAdd(owner.client, gameId, 3, {
      personId: children[0]?.personId,
    });
    await adminAdd(owner.client, gameId, 4, {
      personId: children[1]?.personId,
    });
    await pay(clubId, player.personId, 3000);

    await cancel(owner.client, gameId);

    const told = await noticesOf(db, clubId, "game_cancelled");
    expect(told.every((row) => row.person_id === player.personId)).toBe(true);
    const own = told.filter((row) => row.about_person_id === null);
    expect(own).toHaveLength(1);
    expect(own[0]?.values.credit_sen).toBe(3000);
    const forChildren = told.filter((row) => row.about_person_id !== null);
    expect(forChildren.map((row) => row.about_person_id).sort()).toEqual(
      children.map((child) => child.personId).sort(),
    );
    expect(forChildren.some((row) => "credit_sen" in row.values)).toBe(false);
  });
});

describe("game stopped (spec 0011 AC-16)", () => {
  // Each child's notice reaches the parent, so it says what came back on
  // that child's booking. It once said "Nothing else changes."
  it("tells a parent who paid for two children what came back for each, once", async () => {
    const { clubId, owner, gameId, player } = await quietClub({
      priceSen: 1500,
    });
    const children = [
      await newPerson(clubId, {
        kind: "managed",
        phone: null,
        responsiblePersonId: player.personId,
      }),
      await newPerson(clubId, {
        kind: "managed",
        phone: null,
        responsiblePersonId: player.personId,
      }),
    ];
    await adminAdd(owner.client, gameId, 3, {
      personId: children[0]?.personId,
    });
    await adminAdd(owner.client, gameId, 4, {
      personId: children[1]?.personId,
    });
    await pay(clubId, player.personId, 3000);
    const started = await db.query<{ version: number }>(
      `update public.games set starts_at = now() - interval '1 hour'
        where id = $1 returning version`,
      [gameId],
    );

    must(
      await owner.client.schema("api").rpc("stop_game", {
        request_id: rid(),
        game_id: gameId,
        expected_version: started.rows[0]?.version ?? 0,
        price_sen: 500,
      }),
    );

    const told = await noticesOf(db, clubId, "game_stopped");
    expect(told).toHaveLength(2);
    expect(told.every((row) => row.person_id === player.personId)).toBe(true);
    expect(told.map((row) => row.about_person_id).sort()).toEqual(
      children.map((child) => child.personId).sort(),
    );
    expect(
      told.map((row) => [row.values.price_sen, row.values.credit_sen]),
    ).toEqual([
      [500, 1000],
      [500, 1000],
    ]);
  });
});

describe("game reminders from the sweep (AC-5, AC-13)", () => {
  /** A game whose booking was made two days before the 24 hour window. */
  async function reminderSetup() {
    const club = await quietClub();
    const { bookingId } = await book(club.player.client, club.gameId, 3);
    await db.query(
      "update public.bookings set created_at = now() - interval '2 days' where id = $1",
      [bookingId],
    );
    await moveKickoff(db, club.gameId, new Date(Date.now() + 20 * HOUR));
    return { ...club, bookingId };
  }

  const sweepNow = () => db.query("select app.notice_sweep(now())");

  it("reminds a booked player once, however often it runs", async () => {
    const { clubId, gameId, player } = await reminderSetup();

    const reminders = await rolledBack(db, async () => {
      await sweepNow();
      await sweepNow();
      return noticesOf(db, clubId, "game_reminder");
    });

    expect(reminders).toHaveLength(1);
    const epoch = Math.floor(
      Date.parse(String(reminders[0]?.values.starts_at)) / 1000,
    );
    expect(reminders[0]?.dedupe_key).toBe(
      `game_reminder:${gameId}:${player.personId}:${epoch}`,
    );
  });

  it("leaves out a booking made inside the window", async () => {
    const { clubId, bookingId } = await reminderSetup();

    const reminders = await rolledBack(db, async () => {
      await db.query(
        "update public.bookings set created_at = now() - interval '1 hour' where id = $1",
        [bookingId],
      );
      await sweepNow();
      return noticesOf(db, clubId, "game_reminder");
    });

    expect(reminders).toHaveLength(0);
  });

  it("follows the club's own reminder hours", async () => {
    const { clubId } = await reminderSetup();

    const counts = await rolledBack(db, async () => {
      await db.query(
        "update public.clubs set game_reminder_hours = 2 where id = $1",
        [clubId],
      );
      // A cutoff of 0 keeps the club's own time (spec 0011 AC-29 moves it
      // earlier only for a cutoff of 1 to 48 hours).
      await db.query(
        "update public.games set cancel_hours = 0 where club_id = $1",
        [clubId],
      );
      await sweepNow();
      const early = await noticesOf(db, clubId, "game_reminder");
      await db.query("select app.notice_sweep(now() + interval '18.5 hours')");
      const late = await noticesOf(db, clubId, "game_reminder");
      return [early.length, late.length];
    });

    expect(counts).toEqual([0, 1]);
  });

  it("reminds again for a moved kickoff and drops the old reminder at send", async () => {
    const { clubId, gameId } = await reminderSetup();

    const statuses = await rolledBack(db, async () => {
      await sweepNow();
      const [old] = await noticesOf(db, clubId, "game_reminder");
      await moveKickoff(db, gameId, new Date(Date.now() + 21 * HOUR));
      await sweepNow();
      await db.query("select app.prepare_notice(app.system_actor(), $1)", [
        old?.id,
      ]);
      return (await noticesOf(db, clubId, "game_reminder"))
        .map((row) => row.whatsapp_status)
        .sort();
    });

    expect(statuses).toEqual(["not_needed", "waiting"]);
  });

  it.each([
    [
      "the booking ended",
      "update public.bookings set status = 'cancelled', ended_at = now() where game_id = $1",
    ],
    [
      "the game was cancelled",
      "update public.games set status = 'cancelled' where id = $1",
    ],
    [
      "the game kicked off",
      "update public.games set starts_at = now() - interval '1 minute' where id = $1",
    ],
  ])("is not sent when %s", async (_why, change) => {
    const { clubId, gameId } = await reminderSetup();

    const result = await rolledBack(db, async () => {
      await sweepNow();
      await db.query(change, [gameId]);
      const reminder = await onlyNotice(db, clubId, "game_reminder");
      const prepared = await db.query(
        "select app.prepare_notice(app.system_actor(), $1) as data",
        [reminder.id],
      );
      const after = await onlyNotice(db, clubId, "game_reminder");
      return [prepared.rows[0]?.data, after.whatsapp_status];
    });

    expect(result).toEqual([null, "not_needed"]);
  });
});

describe("next week's game is open (AC-6)", () => {
  it("tells the members who played the series, and nobody else, once", async () => {
    const { clubId, owner, fieldId } = await clubWithOwner();
    await setQuietNow(db, clubId, true);
    const gameId = await newOwnerGame(owner.client, fieldId, { weekly: true });
    const [played, blocked, left, stayedLate] = await Promise.all([
      newPlayer(clubId),
      newPlayer(clubId),
      newPlayer(clubId),
      newPlayer(clubId),
    ]);
    const managed = await newPerson(clubId, {
      kind: "managed",
      phone: null,
      responsiblePersonId: played.personId,
    });
    const guest = await newPerson(clubId, {
      kind: "guest",
      phone: null,
      responsiblePersonId: played.personId,
    });
    await book(played.client, gameId, 2);
    await book(blocked.client, gameId, 3);
    await book(left.client, gameId, 4);
    await book(stayedLate.client, gameId, 5);
    await adminAdd(owner.client, gameId, 6, { personId: managed.personId });
    await adminAdd(owner.client, gameId, 7, { personId: guest.personId });
    must(
      await left.client
        .schema("api")
        .rpc("leave_game", { request_id: rid(), game_id: gameId }),
    );

    const told = await rolledBack(db, async () => {
      await db.query(
        "update public.games set starts_at = starts_at - interval '7 days' where id = $1",
        [gameId],
      );
      await db.query(
        `update public.bookings
            set status = 'cancelled',
                ended_at = (select starts_at + interval '1 minute' from public.games where id = $1)
          where game_id = $1 and person_id = $2`,
        [gameId, stayedLate.personId],
      );
      await db.query(
        `update public.bookings
            set ended_at = (select starts_at - interval '1 hour' from public.games where id = $1)
          where game_id = $1 and person_id = $2`,
        [gameId, left.personId],
      );
      await db.query(
        "update public.club_members set status = 'blocked' where person_id = $1",
        [blocked.personId],
      );
      await db.query("select app.open_series_games()");
      await db.query("select app.open_series_games()");
      return noticesOf(db, clubId, "next_game_open");
    });

    expect(
      told.map((row) => row.about_person_id ?? row.person_id).sort(),
    ).toEqual([played.personId, stayedLate.personId, managed.personId].sort());
    const routed = told.find((row) => row.about_person_id !== null);
    expect(routed?.person_id).toBe(played.personId);
    expect(routed?.values).toMatchObject({
      about_name: managed.displayName,
      price_sen: 1500,
    });
  });
});

describe("quiet hours (AC-14)", () => {
  async function nextSend(
    clubId: string,
    local: string,
    urgent = false,
  ): Promise<string> {
    const result = await db.query<{ at: string }>(
      `select to_char(
                app.next_send_time($1, ($2::timestamp) at time zone 'Asia/Kuala_Lumpur', $3)
                  at time zone 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') as at`,
      [clubId, local, urgent],
    );
    return result.rows[0]?.at ?? "";
  }

  it.each([
    ["23:00", "2027-01-06 08:00"],
    ["22:00", "2027-01-06 08:00"],
    ["02:00", "2027-01-05 08:00"],
    ["07:59", "2027-01-05 08:00"],
    ["08:00", "2027-01-05 08:00"],
    ["21:59", "2027-01-05 21:59"],
  ])("a notice at %s goes at %s by default", async (time, expected) => {
    const { clubId } = await clubWithOwner();
    expect(await nextSend(clubId, `2027-01-05 ${time}`)).toBe(expected);
  });

  it("never holds an urgent notice", async () => {
    const { clubId } = await clubWithOwner();
    expect(await nextSend(clubId, "2027-01-05 23:00", true)).toBe(
      "2027-01-05 23:00",
    );
  });

  it("works for a window that does not cross midnight", async () => {
    const { clubId } = await clubWithOwner();
    await db.query(
      "update public.clubs set quiet_start = '13:00', quiet_end = '15:00' where id = $1",
      [clubId],
    );
    expect(await nextSend(clubId, "2027-01-05 14:00")).toBe("2027-01-05 15:00");
    expect(await nextSend(clubId, "2027-01-05 16:00")).toBe("2027-01-05 16:00");
  });

  it("holds a move on a game days away and sends one within 12 hours at once", async () => {
    const { clubId, owner, gameId, player } = await quietClub();
    const { bookingId } = await book(player.client, gameId, 3);

    await adminMove(owner.client, bookingId, 5);
    await moveKickoff(db, gameId, new Date(Date.now() + 6 * HOUR));
    await adminMove(owner.client, bookingId, 6);

    const [far, near] = await noticesOf(db, clubId, "booking_moved");
    expect(far?.urgent).toBe(false);
    expect(far?.send_after.getTime()).toBeGreaterThan(Date.now() + HOUR);
    expect(near?.urgent).toBe(true);
    expect(near?.send_after).toEqual(near?.created_at);
  });
});

describe("who gets a notice (AC-15)", () => {
  it("sends a person with no phone's news to their responsible person, by name", async () => {
    const { clubId, owner, gameId, player } = await quietClub();
    const guest = await newPerson(clubId, {
      kind: "guest",
      phone: null,
      responsiblePersonId: player.personId,
    });

    await adminAdd(owner.client, gameId, 4, { personId: guest.personId });

    const notice = await onlyNotice(db, clubId, "booking_received");
    expect(notice).toMatchObject({
      person_id: player.personId,
      about_person_id: guest.personId,
      whatsapp_status: "waiting",
    });
    expect(notice.values.about_name).toBe(guest.displayName);
  });

  it("stores no_recipient with no job for a name only walk up", async () => {
    const { clubId, owner, gameId } = await quietClub();

    await adminAdd(owner.client, gameId, 4, { walkUpName: "Walk Up" });

    const notice = await onlyNotice(db, clubId, "booking_received");
    expect(notice.whatsapp_status).toBe("no_recipient");
    expect(await jobsOf(db, notice.id)).toHaveLength(0);
  });

  it("makes no second hop when the responsible person has no phone either", async () => {
    const { clubId, owner, gameId } = await quietClub();
    const host = await newPerson(clubId, { kind: "managed", phone: null });
    const guest = await newPerson(clubId, {
      kind: "guest",
      phone: null,
      responsiblePersonId: host.personId,
    });

    await adminAdd(owner.client, gameId, 4, { personId: guest.personId });

    const notice = await onlyNotice(db, clubId, "booking_received");
    expect(notice).toMatchObject({
      person_id: guest.personId,
      whatsapp_status: "no_recipient",
    });
  });

  it("still tells a blocked member, and never a removed one", async () => {
    const { clubId, owner, gameId, player } = await quietClub();
    const gone = await newSignedInPerson(clubId);
    await book(player.client, gameId, 3);
    await book(gone.client, gameId, 4);
    await db.query(
      "update public.club_members set status = 'blocked' where person_id = $1",
      [player.personId],
    );
    await db.query(
      "update public.club_members set status = 'removed' where person_id = $1",
      [gone.personId],
    );

    await cancel(owner.client, gameId);

    const told = await noticesOf(db, clubId, "game_cancelled");
    expect(told.map((row) => row.person_id)).toEqual([player.personId]);
  });

  it("follows the responsible person's reminder switch", async () => {
    const { clubId, owner, gameId, player } = await quietClub();
    const child = await newPerson(clubId, {
      kind: "managed",
      phone: null,
      responsiblePersonId: player.personId,
    });
    await adminAdd(owner.client, gameId, 4, { personId: child.personId });
    must(
      await player.client.schema("api").rpc("save_notice_switches", {
        remind_games: false,
        notify_next_game: true,
      }),
    );

    const result = await rolledBack(db, async () => {
      await hushOtherClubs(db, clubId);
      await db.query(
        "update public.bookings set created_at = now() - interval '9 days' where game_id = $1",
        [gameId],
      );
      const kickoff = (
        await db.query<{ local: string }>(
          `select to_char((starts_at - interval '20 hours') at time zone 'Asia/Kuala_Lumpur',
                          'YYYY-MM-DD HH24:MI') as local
             from public.games where id = $1`,
          [gameId],
        )
      ).rows[0]?.local;
      await sweepAt(db, kickoff ?? "");
      const reminder = await onlyNotice(db, clubId, "game_reminder");
      return { reminder, jobs: await jobsOf(db, reminder.id) };
    });

    expect(result.reminder).toMatchObject({
      person_id: player.personId,
      about_person_id: child.personId,
      whatsapp_status: "opted_out",
    });
    expect(result.jobs).toHaveLength(0);
  });
});
