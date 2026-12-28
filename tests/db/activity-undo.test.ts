import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newPerson } from "./accounts";
import {
  activeSlot,
  activityCount,
  activityRow,
  adminRemove,
  book,
  clubWithGame,
  clubWithOwner,
  databaseClient,
  insertActivity,
  newHelper,
  newOwnerGame,
  newPlayer,
  peopleOf,
  undo,
} from "./activity";
import { systemClient } from "./clients";
import {
  addCharge,
  charge,
  expectRefused,
  must,
  openSen,
  pay,
  rid,
} from "./fixtures";

// Spec 0007: undo through api.undo_activity, as the owner, helpers and
// players call it (AC-6 to AC-11), the booking_ended row a removal writes
// (AC-1), and the add only record (AC-2). Every test makes its own club.
// A person's money change has no wrapper yet (feature 8 adds it), so those
// rows are added by hand, as that wrapper will write them.

const db = databaseClient();
const system = systemClient();

beforeAll(async () => {
  await db.connect();
});

afterAll(async () => {
  await db.end();
});

/** A game with a signed in player booked on spot 4. */
async function bookedGame(options: { readonly priceSen?: number } = {}) {
  const club = await clubWithGame(options);
  const player = await newPlayer(club.clubId);
  const { bookingId } = await book(player.client, club.gameId, 4);
  return { ...club, player, bookingId };
}

/** The live booking charge of a booking, if it has one. */
async function bookingCharge(
  bookingId: string,
): Promise<{ id: string; amount_sen: number } | undefined> {
  const result = await db.query<{ id: string; amount_sen: number }>(
    `select c.id, c.amount_sen from public.charges c
      where c.booking_id = $1 and c.kind = 'booking' and c.reverses_charge_id is null
        and not exists (select 1 from public.charges r where r.reverses_charge_id = c.id)`,
    [bookingId],
  );
  return result.rows[0];
}

/** The game's start, moved so it started this many minutes ago. */
async function startedMinutesAgo(gameId: string, minutes: number) {
  must(
    await system
      .from("games")
      .update({
        starts_at: new Date(Date.now() - minutes * 60_000).toISOString(),
      })
      .eq("id", gameId),
  );
}

describe("a removal records one row (AC-1)", () => {
  it("writes booking_ended with the spot, the reversed charge and the booked person", async () => {
    const { owner, player, bookingId, gameId } = await bookedGame();
    const charged = await bookingCharge(bookingId);

    const activityId = await adminRemove(owner.client, bookingId);

    const row = await activityRow(db, activityId);
    expect(row).toMatchObject({
      action: "booking_ended",
      area: "bookings",
      actor_kind: "person",
      actor_person_id: owner.personId,
      game_id: gameId,
      booking_id: bookingId,
      before: { slot_no: 4 },
      after: {
        status: "removed",
        reversed_charge_id: charged?.id,
        amount_sen: 1500,
      },
      imported: false,
    });
    expect(await peopleOf(db, activityId)).toEqual([player.personId]);
  });

  it("returns the stored result for the same request id and writes no second row", async () => {
    const { clubId, owner, bookingId } = await bookedGame();
    const requestId = rid();
    const call = () =>
      owner.client.schema("api").rpc("admin_remove_booking", {
        request_id: requestId,
        booking_id: bookingId,
      });
    const first = must(await call());
    const count = await activityCount(db, clubId);

    const second = must(await call());

    expect(second).toEqual(first);
    expect(await activityCount(db, clubId)).toBe(count);
  });

  it("writes no row when the removal is refused", async () => {
    const { clubId, owner, bookingId } = await bookedGame();
    await adminRemove(owner.client, bookingId);
    const count = await activityCount(db, clubId);

    const again = await owner.client.schema("api").rpc("admin_remove_booking", {
      request_id: rid(),
      booking_id: bookingId,
    });

    expect(again.error).not.toBeNull();
    expect(await activityCount(db, clubId)).toBe(count);
  });

  it("writes no row and gives no activity id for a move onto the spot already held", async () => {
    const { clubId, owner, bookingId } = await bookedGame();
    const count = await activityCount(db, clubId);

    const moved = must(
      await owner.client.schema("api").rpc("admin_move_booking", {
        request_id: rid(),
        booking_id: bookingId,
        slot_no: 4,
      }),
    ) as { activity_id: string | null };

    expect(moved.activity_id ?? null).toBeNull();
    expect(await activityCount(db, clubId)).toBe(count);
  });
});

describe("the record is add only (AC-2)", () => {
  /** Runs SQL in a transaction that is always rolled back; gives the error. */
  async function attempt(sql: string, role?: string): Promise<string> {
    await db.query("begin");
    try {
      if (role !== undefined) {
        await db.query(`set local role ${role}`);
      }
      await db.query(sql);
      return "no error";
    } catch (error) {
      return (error as Error).message;
    } finally {
      await db.query("rollback");
    }
  }

  let activityId = "";

  beforeAll(async () => {
    const { owner, bookingId } = await bookedGame();
    activityId = await adminRemove(owner.client, bookingId);
  });

  it.each([
    ["update", "update public.activity set reason = 'x' where id = $ID"],
    ["delete", "delete from public.activity where id = $ID"],
    ["truncate", "truncate public.activity cascade"],
    [
      "update of its people",
      "update public.activity_people set person_id = person_id where activity_id = $ID",
    ],
    [
      "delete of its people",
      "delete from public.activity_people where activity_id = $ID",
    ],
    ["truncate of its people", "truncate public.activity_people"],
  ])("refuses an %s with activity_is_final", async (_label, sql) => {
    expect(await attempt(sql.replace("$ID", `'${activityId}'`))).toBe(
      "activity_is_final",
    );
  });

  it("refuses a delete by the server's own role (service_role)", async () => {
    expect(
      await attempt(
        `delete from public.activity where id = '${activityId}'`,
        "service_role",
      ),
    ).toBe("activity_is_final");
  });

  it("refuses a delete from inside a security definer function", async () => {
    await db.query("begin");
    try {
      await db.query(
        `create function pg_temp.erase(p_id uuid) returns void
           language sql security definer set search_path = ''
           as $$ delete from public.activity where id = p_id $$`,
      );
      const error = await db
        .query("select pg_temp.erase($1)", [activityId])
        .then(
          () => "no error",
          (caught: Error) => caught.message,
        );
      expect(error).toBe("activity_is_final");
    } finally {
      await db.query("rollback");
    }
  });

  it("refuses a signed in person any direct access to either table", async () => {
    expect(
      await attempt("select * from public.activity limit 1", "authenticated"),
    ).toMatch(/permission denied/);
    expect(
      await attempt(
        "select * from public.activity_people limit 1",
        "authenticated",
      ),
    ).toMatch(/permission denied/);
  });
});

describe("undo of a removal (AC-7, AC-11)", () => {
  it("books the person again on the same spot, booked by the undoing admin, at the amount owed then", async () => {
    const { owner, player, gameId, bookingId } = await bookedGame();
    const removed = await adminRemove(owner.client, bookingId);
    // Today's price changes; the undo charges what was owed.
    must(
      await system.from("games").update({ price_sen: 2400 }).eq("id", gameId),
    );

    const result = must(await undo(owner.client, removed)) as {
      undo_activity_id: string;
      activity_id: string;
    };

    expect(result.activity_id).toBe(removed);
    expect(await activeSlot(db, gameId, player.personId)).toBe(4);
    const undoRow = await activityRow(db, result.undo_activity_id);
    const newBookingId = undoRow?.booking_id ?? "";
    expect(newBookingId).not.toBe(bookingId);
    const booking = must(
      await system
        .from("bookings")
        .select("booked_by_person_id, status")
        .eq("id", newBookingId)
        .single(),
    );
    expect(booking).toEqual({
      booked_by_person_id: owner.personId,
      status: "active",
    });
    expect((await bookingCharge(newBookingId))?.amount_sen).toBe(1500);
  });

  it("writes one undo row in the original's area, with its people, pointing at it", async () => {
    const { owner, player, bookingId } = await bookedGame();
    const removed = await adminRemove(owner.client, bookingId);

    const result = must(await undo(owner.client, removed)) as {
      undo_activity_id: string;
    };

    const undoRow = await activityRow(db, result.undo_activity_id);
    expect(undoRow).toMatchObject({
      action: "undo",
      area: "bookings",
      actor_kind: "person",
      actor_person_id: owner.personId,
      undoes_activity_id: removed,
      reason: null,
      after: { slot_no: 4, status: "active", amount_sen: 1500 },
    });
    expect(await peopleOf(db, result.undo_activity_id)).toEqual([
      player.personId,
    ]);
  });

  it("keeps the reason on a booking undo when one is given", async () => {
    const { owner, bookingId } = await bookedGame();
    const removed = await adminRemove(owner.client, bookingId);

    const result = must(
      await undo(owner.client, removed, { reason: "  removed by mistake " }),
    ) as { undo_activity_id: string };

    expect((await activityRow(db, result.undo_activity_id))?.reason).toBe(
      "removed by mistake",
    );
  });

  it("books for free when the removal reversed no charge, even after the price went up", async () => {
    const { owner, gameId, bookingId } = await bookedGame({ priceSen: 0 });
    const removed = await adminRemove(owner.client, bookingId);
    must(
      await system.from("games").update({ price_sen: 1800 }).eq("id", gameId),
    );

    const result = must(await undo(owner.client, removed)) as {
      undo_activity_id: string;
    };

    const undoRow = await activityRow(db, result.undo_activity_id);
    expect(await bookingCharge(undoRow?.booking_id ?? "")).toBeUndefined();
  });

  it("refuses when someone else took the spot since, and writes nothing (AC-10)", async () => {
    const { clubId, owner, gameId, bookingId, player } = await bookedGame();
    const removed = await adminRemove(owner.client, bookingId);
    const other = await newPlayer(clubId);
    await book(other.client, gameId, 4);
    const count = await activityCount(db, clubId);

    expectRefused(await undo(owner.client, removed), "spot_taken");
    expect(await activityCount(db, clubId)).toBe(count);
    expect(await activeSlot(db, gameId, player.personId)).toBeUndefined();
  });

  it("refuses when the person is booked on another spot since", async () => {
    const { owner, gameId, bookingId, player } = await bookedGame();
    const removed = await adminRemove(owner.client, bookingId);
    await book(player.client, gameId, 9);

    expectRefused(await undo(owner.client, removed), "already_booked");
    expect(await activeSlot(db, gameId, player.personId)).toBe(9);
  });

  it("refuses on a cancelled game with game_not_open", async () => {
    const { owner, gameId, bookingId } = await bookedGame();
    const removed = await adminRemove(owner.client, bookingId);
    must(
      await owner.client.schema("api").rpc("cancel_game", {
        request_id: rid(),
        game_id: gameId,
        stop_series: false,
      }),
    );

    expectRefused(await undo(owner.client, removed), "game_not_open");
  });

  it("refuses after the game's start plus its length with game_ended", async () => {
    const { owner, gameId, bookingId } = await bookedGame();
    const removed = await adminRemove(owner.client, bookingId);
    await startedMinutesAgo(gameId, 120);

    expectRefused(await undo(owner.client, removed), "game_ended");
  });
});

describe("who may undo, and in what order it refuses (AC-6, AC-10, AC-11)", () => {
  it("tells a player not_allowed before anything about the row", async () => {
    const { clubId, owner, bookingId } = await bookedGame();
    const removed = await adminRemove(owner.client, bookingId);
    const player = await newPlayer(clubId);

    expectRefused(await undo(player.client, removed), "not_allowed");
    // An id that does not exist reads the same, so ids can't be probed.
    expectRefused(
      await undo(player.client, crypto.randomUUID()),
      "not_allowed",
    );
  });

  it("tells the owner activity_not_found for an unknown id or another club's row", async () => {
    const { owner } = await clubWithOwner();
    const other = await bookedGame();
    const theirs = await adminRemove(other.owner.client, other.bookingId);

    expectRefused(
      await undo(owner.client, crypto.randomUUID()),
      "activity_not_found",
    );
    expectRefused(await undo(owner.client, theirs), "activity_not_found");
  });

  it("refuses a helper without the bookings power", async () => {
    const { clubId, owner, bookingId } = await bookedGame();
    const removed = await adminRemove(owner.client, bookingId);
    const helper = await newHelper(db, clubId, ["games"]);

    expectRefused(await undo(helper.client, removed), "not_allowed");
  });

  it("lets a helper with the bookings power undo a booking row", async () => {
    const { clubId, owner, gameId, bookingId, player } = await bookedGame();
    const removed = await adminRemove(owner.client, bookingId);
    const helper = await newHelper(db, clubId, ["bookings"]);

    must(await undo(helper.client, removed));

    expect(await activeSlot(db, gameId, player.personId)).toBe(4);
  });

  it("refuses a second undo of the same row with activity_already_undone", async () => {
    const { owner, bookingId } = await bookedGame();
    const removed = await adminRemove(owner.client, bookingId);
    must(await undo(owner.client, removed));

    expectRefused(await undo(owner.client, removed), "activity_already_undone");
  });

  it("gives the first result again for the same request id, with one undo row", async () => {
    const { clubId, owner, bookingId } = await bookedGame();
    const removed = await adminRemove(owner.client, bookingId);
    const requestId = rid();
    const first = must(await undo(owner.client, removed, { requestId }));
    const count = await activityCount(db, clubId);

    const second = must(await undo(owner.client, removed, { requestId }));

    expect(second).toEqual(first);
    expect(await activityCount(db, clubId)).toBe(count);
  });

  it("saves one of two undos of the same row sent at once; the other is activity_already_undone", async () => {
    const { clubId, owner, bookingId } = await bookedGame();
    const removed = await adminRemove(owner.client, bookingId);
    const helper = await newHelper(db, clubId, ["bookings"]);

    const results = await Promise.all([
      undo(owner.client, removed),
      undo(helper.client, removed),
    ]);

    const errors = results.map((result) => result.error?.message ?? "saved");
    expect(errors.toSorted()).toEqual(["activity_already_undone", "saved"]);
    const undone = await db.query(
      "select count(*)::int as n from public.activity where undoes_activity_id = $1",
      [removed],
    );
    expect(undone.rows[0]?.n).toBe(1);
  });

  it("never undoes an undo row: no redo", async () => {
    const { owner, bookingId } = await bookedGame();
    const removed = await adminRemove(owner.client, bookingId);
    const result = must(await undo(owner.client, removed)) as {
      undo_activity_id: string;
    };

    expectRefused(
      await undo(owner.client, result.undo_activity_id),
      "activity_not_undoable",
    );
  });

  it("never undoes a game change, a system row or an imported row", async () => {
    const { clubId, owner, gameId, fieldId } = await clubWithGame();
    const cancelled = must(
      await owner.client.schema("api").rpc("cancel_game", {
        request_id: rid(),
        game_id: gameId,
        stop_series: false,
      }),
    ) as { activity_id: string };
    const player = await newPerson(clubId);
    const systemCharge = must(
      await addCharge(clubId, player.personId, 500),
    ) as {
      activity_id: string;
    };
    const otherGame = await newOwnerGame(owner.client, fieldId);
    const imported = await insertActivity(db, {
      clubId,
      action: "booking_ended",
      area: "bookings",
      actorKind: "person",
      actorPersonId: owner.personId,
      gameId: otherGame,
      after: { status: "removed" },
      imported: true,
    });

    for (const id of [
      cancelled.activity_id,
      systemCharge.activity_id,
      imported,
    ]) {
      expectRefused(await undo(owner.client, id), "activity_not_undoable");
    }
  });
});

describe("undo of the other booking writes (AC-7)", () => {
  it("ends an added booking, reverses its charge with reason undo, and keeps the walk up", async () => {
    const { clubId, owner, gameId } = await clubWithGame();
    const added = must(
      await owner.client.schema("api").rpc("admin_add_booking", {
        request_id: rid(),
        game_id: gameId,
        slot_no: 6,
        walk_up_name: `Walk ${rid().slice(0, 6)}`,
      }),
    ) as { booking_id: string; activity_id: string };
    const charged = await bookingCharge(added.booking_id);

    must(await undo(owner.client, added.activity_id));

    const booking = must(
      await system
        .from("bookings")
        .select("status, person_id")
        .eq("id", added.booking_id)
        .single(),
    );
    expect(booking.status).toBe("removed");
    const reversal = await db.query<{ reason: string }>(
      "select reason from public.charges where reverses_charge_id = $1",
      [charged?.id],
    );
    expect(reversal.rows).toEqual([{ reason: "undo" }]);
    const member = must(
      await system
        .from("club_members")
        .select("member_kind")
        .eq("club_id", clubId)
        .eq("person_id", booking.person_id),
    );
    expect(member).toEqual([{ member_kind: "walk_up" }]);
  });

  it("lets an admin undo a player's own booking", async () => {
    const { clubId, owner, gameId } = await clubWithGame();
    const player = await newPlayer(clubId);
    const { activityId } = await book(player.client, gameId, 3);

    must(await undo(owner.client, activityId));

    expect(await activeSlot(db, gameId, player.personId)).toBeUndefined();
  });

  it("lets an admin undo a player's own leave", async () => {
    const { owner, player, gameId } = await bookedGame();
    const left = must(
      await player.client
        .schema("api")
        .rpc("leave_game", { request_id: rid(), game_id: gameId }),
    ) as { activity_id: string };

    must(await undo(owner.client, left.activity_id));

    expect(await activeSlot(db, gameId, player.personId)).toBe(4);
  });

  it("refuses to undo an add when the booking moved since", async () => {
    const { owner, player, gameId } = await bookedGame();
    const placed = await db.query<{ id: string }>(
      "select id from public.activity where game_id = $1 and action = 'booking_placed'",
      [gameId],
    );
    must(
      await player.client.schema("api").rpc("move_my_booking", {
        request_id: rid(),
        game_id: gameId,
        slot_no: 8,
      }),
    );

    expectRefused(
      await undo(owner.client, placed.rows[0]?.id ?? ""),
      "undo_changed_since",
    );
  });

  async function moved() {
    const game = await bookedGame();
    const data = must(
      await game.owner.client.schema("api").rpc("admin_move_booking", {
        request_id: rid(),
        booking_id: game.bookingId,
        slot_no: 7,
      }),
    ) as { activity_id: string };
    return { ...game, movedId: data.activity_id };
  }

  it("moves a booking back to its old spot", async () => {
    const { owner, player, gameId, movedId } = await moved();

    must(await undo(owner.client, movedId));

    expect(await activeSlot(db, gameId, player.personId)).toBe(4);
  });

  it("refuses to undo a move when the booking moved again", async () => {
    const { owner, player, gameId, movedId } = await moved();
    must(
      await player.client.schema("api").rpc("move_my_booking", {
        request_id: rid(),
        game_id: gameId,
        slot_no: 9,
      }),
    );

    expectRefused(await undo(owner.client, movedId), "undo_changed_since");
  });

  it("refuses to undo a move when the old spot is taken", async () => {
    const { clubId, owner, gameId, movedId } = await moved();
    const other = await newPlayer(clubId);
    await book(other.client, gameId, 4);

    expectRefused(await undo(owner.client, movedId), "spot_taken");
  });

  async function swapped() {
    const game = await bookedGame();
    const other = await newPlayer(game.clubId);
    const otherBooking = await book(other.client, game.gameId, 9);
    const data = must(
      await game.owner.client.schema("api").rpc("admin_move_booking", {
        request_id: rid(),
        booking_id: game.bookingId,
        slot_no: 9,
        expected_holder_booking_id: otherBooking.bookingId,
      }),
    ) as { activity_id: string };
    return { ...game, other, swapId: data.activity_id };
  }

  it("records a swap with both people and trades them back on undo", async () => {
    const { owner, player, other, gameId, swapId } = await swapped();
    expect(await peopleOf(db, swapId)).toEqual(
      [player.personId, other.personId].toSorted(),
    );
    expect(await activeSlot(db, gameId, player.personId)).toBe(9);

    must(await undo(owner.client, swapId));

    expect(await activeSlot(db, gameId, player.personId)).toBe(4);
    expect(await activeSlot(db, gameId, other.personId)).toBe(9);
  });

  it("refuses to undo a swap after one of them left", async () => {
    const { owner, other, gameId, swapId } = await swapped();
    must(
      await other.client
        .schema("api")
        .rpc("leave_game", { request_id: rid(), game_id: gameId }),
    );

    expectRefused(await undo(owner.client, swapId), "undo_changed_since");
  });
});

describe("undo of a role or powers change (AC-9)", () => {
  async function setRole(
    client: Awaited<ReturnType<typeof clubWithOwner>>["owner"]["client"],
    memberId: string,
    role: "player" | "helper",
  ): Promise<string> {
    const data = must(
      await client
        .schema("api")
        .rpc("set_role", { request_id: rid(), member_id: memberId, role }),
    ) as { activity_id: string };
    return data.activity_id;
  }

  async function setPowers(
    client: Awaited<ReturnType<typeof clubWithOwner>>["owner"]["client"],
    memberId: string,
    powers: readonly string[],
  ): Promise<string> {
    const data = must(
      await client.schema("api").rpc("set_helper_powers", {
        request_id: rid(),
        member_id: memberId,
        powers: [...powers],
      }),
    ) as { activity_id: string };
    return data.activity_id;
  }

  async function roleOf(memberId: string): Promise<string> {
    const row = must(
      await system
        .from("club_members")
        .select("role")
        .eq("id", memberId)
        .single(),
    );
    return row.role;
  }

  async function livePowers(memberId: string): Promise<readonly string[]> {
    const result = await db.query<{ power: string }>(
      "select power from public.helper_powers where member_id = $1 and revoked_at is null order by power",
      [memberId],
    );
    return result.rows.map((row) => row.power);
  }

  it("sets a promoted player back to player and keeps the role history", async () => {
    const { clubId, owner } = await clubWithOwner();
    const member = await newPerson(clubId);
    const promoted = await setRole(owner.client, member.memberId, "helper");
    const history = async () =>
      (
        await db.query<{ n: number }>(
          "select count(*)::int as n from public.role_changes where member_id = $1",
          [member.memberId],
        )
      ).rows[0]?.n;
    const before = await history();

    must(await undo(owner.client, promoted));

    expect(await roleOf(member.memberId)).toBe("player");
    expect(await history()).toBe((before ?? 0) + 1);
  });

  it("refuses once the role changed again since", async () => {
    const { clubId, owner } = await clubWithOwner();
    const member = await newPerson(clubId);
    const promoted = await setRole(owner.client, member.memberId, "helper");
    await setRole(owner.client, member.memberId, "player");

    expectRefused(await undo(owner.client, promoted), "undo_changed_since");
  });

  it("makes a demoted helper a helper again with the powers the demotion took", async () => {
    const { clubId, owner } = await clubWithOwner();
    const member = await newPerson(clubId, { role: "helper" });
    await setPowers(owner.client, member.memberId, ["bookings", "cash"]);
    const demoted = await setRole(owner.client, member.memberId, "player");

    must(await undo(owner.client, demoted));

    expect(await roleOf(member.memberId)).toBe("helper");
    expect(await livePowers(member.memberId)).toEqual(["bookings", "cash"]);
  });

  it("sets the powers back to the set before the change", async () => {
    const { clubId, owner } = await clubWithOwner();
    const member = await newPerson(clubId, { role: "helper" });
    await setPowers(owner.client, member.memberId, ["bookings"]);
    const changed = await setPowers(owner.client, member.memberId, [
      "bookings",
      "payments",
    ]);

    must(await undo(owner.client, changed));

    expect(await livePowers(member.memberId)).toEqual(["bookings"]);
  });

  it("refuses a powers undo after the helper was demoted", async () => {
    const { clubId, owner } = await clubWithOwner();
    const member = await newPerson(clubId, { role: "helper" });
    const changed = await setPowers(owner.client, member.memberId, ["games"]);
    await setRole(owner.client, member.memberId, "player");

    expectRefused(await undo(owner.client, changed), "undo_changed_since");
  });

  it("refuses a role undo for a member blocked since", async () => {
    const { clubId, owner } = await clubWithOwner();
    const member = await newPerson(clubId);
    const promoted = await setRole(owner.client, member.memberId, "helper");
    must(
      await system
        .from("club_members")
        .update({ status: "blocked" })
        .eq("id", member.memberId),
    );

    expectRefused(await undo(owner.client, promoted), "undo_changed_since");
  });

  it("lets only the owner undo a role change", async () => {
    const { clubId, owner } = await clubWithOwner();
    const member = await newPerson(clubId);
    const promoted = await setRole(owner.client, member.memberId, "helper");
    const helper = await newHelper(db, clubId, [
      "bookings",
      "games",
      "payments",
      "cash",
      "players",
    ]);

    expectRefused(await undo(helper.client, promoted), "not_allowed");
  });
});

describe("undo of a person's money change (AC-8)", () => {
  /** A charge on the player with a person actor row, as feature 8 will write it. */
  async function chargeRow(clubId: string, actorId: string, personId: string) {
    const { chargeId } = await charge(clubId, personId, 1200);
    const activityId = await insertActivity(db, {
      clubId,
      action: "charge_added",
      area: "payments",
      actorKind: "person",
      actorPersonId: actorId,
      chargeId,
      after: {
        amount_sen: 1200,
        pot: "social",
        kind: "adjustment",
        person_id: personId,
        payer_person_id: personId,
      },
      people: [personId],
    });
    return { chargeId, activityId };
  }

  /** A payment from the payer with a person actor row. */
  async function paymentRow(
    clubId: string,
    actorId: string,
    payerId: string,
    options: {
      readonly method?: "transfer" | "cash";
      readonly chargeIds?: readonly string[];
      readonly receivedBy?: string;
    } = {},
  ) {
    const method = options.method ?? "transfer";
    const paymentId = await pay(clubId, payerId, 1200, {
      method,
      chargeIds: options.chargeIds,
      receivedByPersonId: options.receivedBy,
    });
    const activityId = await insertActivity(db, {
      clubId,
      action: "payment_recorded",
      area: method === "cash" ? "cash" : "payments",
      actorKind: "person",
      actorPersonId: actorId,
      paymentId,
      after: {
        direction: "in",
        method,
        amount_sen: 1200,
        charge_ids: [...(options.chargeIds ?? [])],
      },
      people: [payerId],
    });
    return { paymentId, activityId };
  }

  async function moneyClub() {
    const { clubId, owner } = await clubWithOwner();
    const payer = await newPerson(clubId);
    const helper = await newHelper(db, clubId, ["payments"]);
    return { clubId, owner, payer, helper };
  }

  it("asks for a reason, then reverses the charge with the trimmed reason", async () => {
    const { clubId, owner, payer, helper } = await moneyClub();
    const { chargeId, activityId } = await chargeRow(
      clubId,
      owner.personId,
      payer.personId,
    );

    expectRefused(await undo(helper.client, activityId), "reason_required");
    expectRefused(
      await undo(helper.client, activityId, { reason: "   " }),
      "reason_required",
    );
    const result = must(
      await undo(helper.client, activityId, { reason: "  wrong amount  " }),
    ) as { undo_activity_id: string };

    const reversal = await db.query<{ reason: string }>(
      "select reason from public.charges where reverses_charge_id = $1",
      [chargeId],
    );
    expect(reversal.rows).toEqual([{ reason: "wrong amount" }]);
    expect(await activityRow(db, result.undo_activity_id)).toMatchObject({
      area: "payments",
      reason: "wrong amount",
      charge_id: chargeId,
    });
    expectRefused(
      await undo(helper.client, activityId, { reason: "again" }),
      "activity_already_undone",
    );
  });

  it("refuses a reason over 200 letters", async () => {
    const { clubId, owner, payer } = await moneyClub();
    const { activityId } = await chargeRow(
      clubId,
      owner.personId,
      payer.personId,
    );

    expectRefused(
      await undo(owner.client, activityId, { reason: "a".repeat(201) }),
      "reason_required",
    );
  });

  it("turns money paid against the charge into the payer's credit", async () => {
    const { clubId, owner, payer } = await moneyClub();
    const { chargeId, activityId } = await chargeRow(
      clubId,
      owner.personId,
      payer.personId,
    );
    await pay(clubId, payer.personId, 1200, { chargeIds: [chargeId] });

    must(await undo(owner.client, activityId, { reason: "not owed" }));

    const balance = must(
      await system
        .schema("api")
        .rpc("system_balance", { club_id: clubId, person_id: payer.personId }),
    );
    expect(balance[0]).toMatchObject({ owed_sen: 0, credit_sen: 1200 });
  });

  it("refuses with undo_changed_since, not charge_already_reversed, when reversed by hand first", async () => {
    const { clubId, owner, payer } = await moneyClub();
    const { chargeId, activityId } = await chargeRow(
      clubId,
      owner.personId,
      payer.personId,
    );
    must(
      await system.schema("api").rpc("system_reverse_charge", {
        request_id: rid(),
        charge_id: chargeId,
        reason: "by hand",
      }),
    );
    const count = await activityCount(db, clubId);

    expectRefused(
      await undo(owner.client, activityId, { reason: "again" }),
      "undo_changed_since",
    );
    expect(await activityCount(db, clubId)).toBe(count);
  });

  it("never lets a helper undo a charge on their own balance", async () => {
    const { clubId, owner, helper } = await moneyClub();
    const { activityId } = await chargeRow(
      clubId,
      owner.personId,
      helper.personId,
    );

    expectRefused(
      await undo(helper.client, activityId, { reason: "mine" }),
      "own_payment_not_allowed",
    );
  });

  it("refuses a player", async () => {
    const { clubId, owner, payer } = await moneyClub();
    const { activityId } = await chargeRow(
      clubId,
      owner.personId,
      payer.personId,
    );
    const player = await newPlayer(clubId);

    expectRefused(
      await undo(player.client, activityId, { reason: "x" }),
      "not_allowed",
    );
  });

  it("opens the charges a payment covered again when the payment is undone", async () => {
    const { clubId, owner, payer } = await moneyClub();
    const { chargeId } = await charge(clubId, payer.personId, 1200);
    const { activityId } = await paymentRow(
      clubId,
      owner.personId,
      payer.personId,
      { chargeIds: [chargeId] },
    );
    expect(await openSen(chargeId)).toBe(0);

    must(await undo(owner.client, activityId, { reason: "bounced" }));

    expect(await openSen(chargeId)).toBe(1200);
  });

  it("passes payment_already_refunded through when a refund draws on the payment", async () => {
    const { clubId, owner, payer } = await moneyClub();
    const { activityId } = await paymentRow(
      clubId,
      owner.personId,
      payer.personId,
    );
    await pay(clubId, payer.personId, 500, { direction: "out" });

    expectRefused(
      await undo(owner.client, activityId, { reason: "bounced" }),
      "payment_already_refunded",
    );
  });

  it("needs the cash power for a cash payment: a payments helper is refused, the owner may", async () => {
    const { clubId, owner, payer, helper } = await moneyClub();
    const cashier = await newPerson(clubId, { role: "helper" });
    const { activityId } = await paymentRow(
      clubId,
      owner.personId,
      payer.personId,
      { method: "cash", receivedBy: cashier.personId },
    );

    expectRefused(
      await undo(helper.client, activityId, { reason: "miscounted" }),
      "not_allowed",
    );
    must(await undo(owner.client, activityId, { reason: "miscounted" }));
  });

  it("never undoes the system's own money rows", async () => {
    const { clubId, owner, payer } = await moneyClub();
    const added = must(await addCharge(clubId, payer.personId, 300)) as {
      activity_id: string;
    };
    const paid = must(
      await system.schema("api").rpc("system_record_payment", {
        request_id: rid(),
        club_id: clubId,
        payer_person_id: payer.personId,
        direction: "in",
        method: "transfer",
        amount_sen: 300,
      }),
    ) as { activity_id: string };

    for (const id of [added.activity_id, paid.activity_id]) {
      expectRefused(
        await undo(owner.client, id, { reason: "x" }),
        "activity_not_undoable",
      );
    }
  });
});
