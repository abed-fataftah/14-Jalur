import { Client as PgClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, localParts } from "@/lib/game-time";
import {
  clientWithToken,
  newPerson,
  newSignedInPerson,
  type Client,
} from "./accounts";
import { systemClient, visitorClient } from "./clients";
import {
  balance,
  expectRefused,
  must,
  newClub,
  pay,
  randomPhone,
  rid,
} from "./fixtures";

// Spec 0006: pitch booking, through the api wrappers as a signed in player,
// owner or helper. Each test makes its own club, so no test sees another's
// games or money. Helper powers are inserted over a direct Postgres
// connection, as in powers.test.ts.

const KL = "Asia/Kuala_Lumpur";
const DB_URL =
  process.env.SUPABASE_DB_URL ??
  "postgresql://postgres:postgres@127.0.0.1:54422/postgres";

const system = systemClient();
const db = new PgClient({ connectionString: DB_URL });

beforeAll(async () => {
  await db.connect();
});

afterAll(async () => {
  await db.end();
});

type GameOptions = {
  readonly price_sen?: number;
  readonly positions_matter?: boolean;
  readonly keepers_open_hours?: number;
  readonly player_limit?: number;
  readonly days_ahead?: number;
};

/** A club with a signed in owner and one field. */
async function clubWithOwner() {
  const clubId = await newClub();
  const owner = await newSignedInPerson(clubId, { role: "owner" });
  const field = must(
    await owner.client.schema("api").rpc("add_field", {
      request_id: rid(),
      name: `Field ${rid().slice(0, 8)}`,
    }),
  ) as { field_id: string };
  return { clubId, owner, fieldId: field.field_id };
}

/** A 7 a side 2-3-1 game made by the owner, 3 days ahead by default. */
async function ownerGame(
  owner: { readonly client: Client },
  fieldId: string,
  options: GameOptions = {},
): Promise<string> {
  const data = must(
    await owner.client.schema("api").rpc("create_game", {
      request_id: rid(),
      field_id: fieldId,
      local_date: addDays(
        localParts(new Date(), KL).date,
        options.days_ahead ?? 3,
      ),
      local_start: "21:00",
      duration_minutes: 90,
      players_per_side: 7,
      formation: "2-3-1",
      player_limit: options.player_limit ?? 14,
      price_sen: options.price_sen ?? 1500,
      positions_matter: options.positions_matter ?? false,
      repeat_weekly: false,
      keepers_open_hours: options.keepers_open_hours ?? 24,
    }),
  ) as { game_id: string };
  return data.game_id;
}

/** A club, its owner, a game and one signed in player. */
async function gameWithPlayer(options: GameOptions = {}) {
  const club = await clubWithOwner();
  const gameId = await ownerGame(club.owner, club.fieldId, options);
  const player = await newSignedInPerson(club.clubId);
  return { ...club, gameId, player };
}

function bookSpot(
  client: Client,
  gameId: string,
  slot?: number,
  requestId = rid(),
) {
  return client.schema("api").rpc("book_spot", {
    request_id: requestId,
    game_id: gameId,
    slot_no: slot,
  });
}

function moveMine(client: Client, gameId: string, slot: number) {
  return client.schema("api").rpc("move_my_booking", {
    request_id: rid(),
    game_id: gameId,
    slot_no: slot,
  });
}

function leave(client: Client, gameId: string, requestId = rid()) {
  return client.schema("api").rpc("leave_game", {
    request_id: requestId,
    game_id: gameId,
  });
}

function adminAdd(
  client: Client,
  args: {
    readonly game_id: string;
    readonly slot_no: number;
    readonly person_id?: string;
    readonly walk_up_name?: string;
    readonly walk_up_phone?: string;
  },
) {
  return client
    .schema("api")
    .rpc("admin_add_booking", { request_id: rid(), ...args });
}

function adminMove(
  client: Client,
  bookingId: string,
  slot: number,
  expectedHolder?: string,
) {
  return client.schema("api").rpc("admin_move_booking", {
    request_id: rid(),
    booking_id: bookingId,
    slot_no: slot,
    expected_holder_booking_id: expectedHolder,
  });
}

function adminRemove(client: Client, bookingId: string) {
  return client.schema("api").rpc("admin_remove_booking", {
    request_id: rid(),
    booking_id: bookingId,
  });
}

/** Books and gives the booking id and the slot Postgres saved. */
async function booked(
  client: Client,
  gameId: string,
  slot?: number,
): Promise<{ readonly bookingId: string; readonly slotNo: number }> {
  const data = must(await bookSpot(client, gameId, slot)) as {
    booking_id: string;
    slot_no: number;
  };
  return { bookingId: data.booking_id, slotNo: data.slot_no };
}

/** Active bookings of a game with the slot each holds, in slot order. */
async function activeBookings(gameId: string) {
  const rows = must(
    await system
      .from("bookings")
      .select("id, person_id, booked_by_person_id, spots (slot_no)")
      .eq("game_id", gameId)
      .eq("status", "active"),
  );
  return rows
    .map((row) => ({
      id: row.id,
      personId: row.person_id,
      bookedBy: row.booked_by_person_id,
      slotNo: row.spots.slot_no,
    }))
    .toSorted((a, b) => a.slotNo - b.slotNo);
}

async function bookingRow(bookingId: string) {
  return must(
    await system
      .from("bookings")
      .select("id, status, ended_at, spots (slot_no)")
      .eq("id", bookingId)
      .single(),
  );
}

/** Every charge row tied to a booking, oldest first. */
async function chargesOf(bookingId: string) {
  return must(
    await system
      .from("charges")
      .select(
        "id, kind, amount_sen, reverses_charge_id, reason, payer_person_id",
      )
      .eq("booking_id", bookingId)
      .order("created_at"),
  );
}

async function spotRoles(gameId: string) {
  return must(
    await system
      .from("spots")
      .select("id, slot_no, role")
      .eq("game_id", gameId)
      .eq("status", "open")
      .order("slot_no"),
  );
}

async function setPosition(memberId: string, position: string): Promise<void> {
  must(
    await system
      .from("club_members")
      .update({ favourite_position: position })
      .eq("id", memberId),
  );
}

/** Moves the start so kickoff was this many minutes ago (negative: ahead). */
async function startMinutesAgo(gameId: string, minutes: number): Promise<void> {
  must(
    await system
      .from("games")
      .update({
        starts_at: new Date(Date.now() - minutes * 60_000).toISOString(),
      })
      .eq("id", gameId),
  );
}

async function gameVersion(gameId: string): Promise<number> {
  const row = must(
    await system.from("games").select("version").eq("id", gameId).single(),
  );
  return row.version;
}

async function grantPower(
  clubId: string,
  memberId: string,
  grantedBy: string,
  power: string,
): Promise<void> {
  await db.query(
    "insert into public.helper_powers (club_id, member_id, power, granted_by_person_id) values ($1, $2, $3, $4)",
    [clubId, memberId, power, grantedBy],
  );
}

describe("api.book_spot (AC-2, AC-3)", () => {
  it("books the picked spot and charges the game price once (AC-2)", async () => {
    const { gameId, player } = await gameWithPlayer({ price_sen: 1500 });

    const saved = await booked(player.client, gameId, 5);

    expect(saved.slotNo).toBe(5);
    expect(await activeBookings(gameId)).toEqual([
      {
        id: saved.bookingId,
        personId: player.personId,
        bookedBy: player.personId,
        slotNo: 5,
      },
    ]);
    const charges = await chargesOf(saved.bookingId);
    expect(charges).toHaveLength(1);
    expect(charges[0]).toMatchObject({ kind: "booking", amount_sen: 1500 });
  });

  it("charges the spot's own price when it has one, the game price elsewhere (AC-17)", async () => {
    const { clubId, gameId, player } = await gameWithPlayer({
      price_sen: 1500,
    });
    const other = await newSignedInPerson(clubId);
    const spots = await spotRoles(gameId);
    must(
      await system
        .from("spots")
        .update({ price_sen: 900 })
        .eq("id", spots.find((spot) => spot.slot_no === 3)?.id ?? ""),
    );

    const onPriced = await booked(player.client, gameId, 3);
    const onPlain = await booked(other.client, gameId, 4);

    expect((await chargesOf(onPriced.bookingId))[0]?.amount_sen).toBe(900);
    expect((await chargesOf(onPlain.bookingId))[0]?.amount_sen).toBe(1500);
  });

  it("writes no charge for a free game", async () => {
    const { gameId, player } = await gameWithPlayer({ price_sen: 0 });

    const saved = await booked(player.client, gameId, 1);

    expect(await chargesOf(saved.bookingId)).toEqual([]);
  });

  it("never raises the game version, so a booking never makes an edit stale (AC-17)", async () => {
    const { gameId, player } = await gameWithPlayer();
    const before = await gameVersion(gameId);

    await booked(player.client, gameId, 2);
    must(await moveMine(player.client, gameId, 3));
    must(await leave(player.client, gameId));

    expect(await gameVersion(gameId)).toBe(before);
  });

  it("picks the lowest open spot of the favourite position when no slot is sent (AC-3)", async () => {
    const { gameId, player } = await gameWithPlayer({
      positions_matter: true,
      keepers_open_hours: 0,
    });
    await setPosition(player.memberId, "midfielder");
    const firstMid = (await spotRoles(gameId)).find(
      (spot) => spot.role === "midfielder",
    );

    const saved = await booked(player.client, gameId);

    expect(saved.slotNo).toBe(firstMid?.slot_no);
  });

  it("picks the lowest open spot when the favourite position is any (AC-3)", async () => {
    const { clubId, gameId, player } = await gameWithPlayer();
    const first = await newSignedInPerson(clubId);
    await booked(first.client, gameId, 1);

    const saved = await booked(player.client, gameId);

    expect(saved.slotNo).toBe(2);
  });

  it("refuses a second booking by the same player with already_booked", async () => {
    const { gameId, player } = await gameWithPlayer();
    await booked(player.client, gameId, 1);

    expectRefused(await bookSpot(player.client, gameId, 2), "already_booked");
    expect(await activeBookings(gameId)).toHaveLength(1);
  });

  it("refuses a spot someone holds with spot_taken (AC-7)", async () => {
    const { clubId, gameId, player } = await gameWithPlayer();
    const first = await newSignedInPerson(clubId);
    await booked(first.client, gameId, 4);

    expectRefused(await bookSpot(player.client, gameId, 4), "spot_taken");
  });

  it("lets exactly one of two players racing for the same spot save (AC-7)", async () => {
    const { clubId, gameId, player } = await gameWithPlayer();
    const rival = await newSignedInPerson(clubId);

    const results = await Promise.all([
      bookSpot(player.client, gameId, 6),
      bookSpot(rival.client, gameId, 6),
    ]);

    const errors = results.map((result) => result.error?.message ?? "saved");
    expect(errors.toSorted()).toEqual(["saved", "spot_taken"]);
    expect(await activeBookings(gameId)).toHaveLength(1);
  });

  it("refuses a slot above the limit or a closed spot with spot_not_found", async () => {
    const { gameId, player } = await gameWithPlayer({ player_limit: 14 });

    expectRefused(await bookSpot(player.client, gameId, 15), "spot_not_found");
    expectRefused(await bookSpot(player.client, gameId, 99), "spot_not_found");
  });

  it("answers game_full when every spot is taken and no slot is sent", async () => {
    const { gameId, owner, player } = await gameWithPlayer({ price_sen: 0 });
    for (let slot = 1; slot <= 14; slot += 1) {
      must(
        await adminAdd(owner.client, {
          game_id: gameId,
          slot_no: slot,
          walk_up_name: `Walk ${slot}`,
        }),
      );
    }

    expectRefused(await bookSpot(player.client, gameId), "game_full");
  });

  it("books once for a repeated request id, with one charge (AC-8)", async () => {
    const { gameId, player } = await gameWithPlayer({ price_sen: 1500 });
    const requestId = rid();

    const first = must(await bookSpot(player.client, gameId, 3, requestId));
    const again = must(await bookSpot(player.client, gameId, 3, requestId));

    expect(again).toEqual(first);
    const bookings = await activeBookings(gameId);
    expect(bookings).toHaveLength(1);
    expect(await chargesOf(bookings[0]?.id ?? "")).toHaveLength(1);
  });

  it("runs again with a new request id after a refused try (AC-8)", async () => {
    const { clubId, gameId, player } = await gameWithPlayer();
    const holder = await newSignedInPerson(clubId);
    const holderBooking = await booked(holder.client, gameId, 2);
    expectRefused(await bookSpot(player.client, gameId, 2), "spot_taken");
    must(await leave(holder.client, gameId));

    const retried = await booked(player.client, gameId, 2);

    expect(retried.slotNo).toBe(2);
    expect(retried.bookingId).not.toBe(holderBooking.bookingId);
  });
});

describe("keeper spots (AC-4)", () => {
  async function keeperGame(hours: number, daysAhead = 3) {
    const setup = await gameWithPlayer({
      positions_matter: true,
      keepers_open_hours: hours,
      days_ahead: daysAhead,
    });
    const keeper = (await spotRoles(setup.gameId)).find(
      (spot) => spot.role === "keeper",
    );
    return { ...setup, keeperSlot: keeper?.slot_no ?? 0 };
  }

  it("holds a keeper spot from a player who is not a keeper while kickoff is far", async () => {
    const { gameId, player, keeperSlot } = await keeperGame(24);

    expectRefused(
      await bookSpot(player.client, gameId, keeperSlot),
      "keeper_spot_held",
    );
  });

  it("lets a keeper book a held keeper spot", async () => {
    const { gameId, player, keeperSlot } = await keeperGame(24);
    await setPosition(player.memberId, "keeper");

    expect((await booked(player.client, gameId, keeperSlot)).slotNo).toBe(
      keeperSlot,
    );
  });

  it("holds nothing when the keeper hours are 0", async () => {
    const { gameId, player, keeperSlot } = await keeperGame(0);

    expect((await booked(player.client, gameId, keeperSlot)).slotNo).toBe(
      keeperSlot,
    );
  });

  it("opens keeper spots to everyone inside the keeper hours", async () => {
    const { gameId, player, keeperSlot } = await keeperGame(72);
    // Kickoff in 10 hours: inside a 72 hour window, so the hold is over.
    await startMinutesAgo(gameId, -600);

    expect((await booked(player.client, gameId, keeperSlot)).slotNo).toBe(
      keeperSlot,
    );
  });

  it("holds nothing when positions do not matter", async () => {
    const { gameId, player } = await gameWithPlayer({
      positions_matter: false,
      keepers_open_hours: 72,
    });

    expect((await booked(player.client, gameId, 1)).slotNo).toBe(1);
  });

  it("never picks a held keeper spot for a player with no slot (AC-3)", async () => {
    const { gameId, player, keeperSlot } = await keeperGame(24);

    const saved = await booked(player.client, gameId);

    expect(saved.slotNo).not.toBe(keeperSlot);
  });

  it("refuses moving onto a held keeper spot", async () => {
    const { gameId, player, keeperSlot } = await keeperGame(24);
    const outfield = (await spotRoles(gameId)).find(
      (spot) => spot.role !== "keeper",
    );
    await booked(player.client, gameId, outfield?.slot_no);

    expectRefused(
      await moveMine(player.client, gameId, keeperSlot),
      "keeper_spot_held",
    );
  });

  it("does not hold keeper spots from an admin add", async () => {
    const { gameId, owner, keeperSlot } = await keeperGame(24);

    must(
      await adminAdd(owner.client, {
        game_id: gameId,
        slot_no: keeperSlot,
        walk_up_name: "Walk up outfield",
      }),
    );
    expect((await activeBookings(gameId))[0]?.slotNo).toBe(keeperSlot);
  });
});

describe("api.move_my_booking (AC-5)", () => {
  it("moves the booking to another open spot, keeping its id and its charge", async () => {
    const { gameId, player } = await gameWithPlayer();
    const saved = await booked(player.client, gameId, 2);
    const chargesBefore = await chargesOf(saved.bookingId);

    const moved = must(await moveMine(player.client, gameId, 9)) as {
      booking_id: string;
      slot_no: number;
    };

    expect(moved).toEqual({
      booking_id: saved.bookingId,
      slot_no: 9,
      activity_id: expect.any(String),
    });
    expect((await bookingRow(saved.bookingId)).spots.slot_no).toBe(9);
    expect(await chargesOf(saved.bookingId)).toEqual(chargesBefore);
  });

  it("changes nothing when moving onto the spot already held", async () => {
    const { gameId, player } = await gameWithPlayer();
    const saved = await booked(player.client, gameId, 2);

    const result = must(await moveMine(player.client, gameId, 2));

    expect(result).toEqual({
      booking_id: saved.bookingId,
      slot_no: 2,
      activity_id: null,
    });
    expect(await activeBookings(gameId)).toHaveLength(1);
  });

  it("refuses moving onto a taken spot with spot_taken", async () => {
    const { clubId, gameId, player } = await gameWithPlayer();
    const other = await newSignedInPerson(clubId);
    await booked(other.client, gameId, 7);
    await booked(player.client, gameId, 2);

    expectRefused(await moveMine(player.client, gameId, 7), "spot_taken");
  });

  it("refuses a player with no booking with not_booked", async () => {
    const { gameId, player } = await gameWithPlayer();

    expectRefused(await moveMine(player.client, gameId, 3), "not_booked");
  });
});

describe("api.leave_game (AC-6)", () => {
  it("cancels the booking, opens the spot and reverses the charge with booking_left", async () => {
    const { gameId, player } = await gameWithPlayer({ price_sen: 1500 });
    const saved = await booked(player.client, gameId, 4);

    must(await leave(player.client, gameId));

    const row = await bookingRow(saved.bookingId);
    expect(row.status).toBe("cancelled");
    expect(row.ended_at).not.toBeNull();
    expect(await activeBookings(gameId)).toEqual([]);
    const charges = await chargesOf(saved.bookingId);
    expect(charges).toHaveLength(2);
    expect(charges[1]).toMatchObject({
      amount_sen: -1500,
      reverses_charge_id: charges[0]?.id,
      reason: "booking_left",
    });
  });

  it("turns money already paid against the booking into credit", async () => {
    const { clubId, gameId, player } = await gameWithPlayer({
      price_sen: 1500,
    });
    const saved = await booked(player.client, gameId, 4);
    const chargeId = (await chargesOf(saved.bookingId))[0]?.id ?? "";
    await pay(clubId, player.personId, 1500, { chargeIds: [chargeId] });
    expect(await balance(clubId, player.personId)).toEqual({
      owedSen: 0,
      creditSen: 0,
    });

    must(await leave(player.client, gameId));

    expect(await balance(clubId, player.personId)).toEqual({
      owedSen: 0,
      creditSen: 1500,
    });
  });

  it("lets someone else book the spot that opened", async () => {
    const { clubId, gameId, player } = await gameWithPlayer();
    const other = await newSignedInPerson(clubId);
    await booked(player.client, gameId, 4);
    must(await leave(player.client, gameId));

    expect((await booked(other.client, gameId, 4)).slotNo).toBe(4);
  });

  it("refuses a player with no booking with not_booked", async () => {
    const { gameId, player } = await gameWithPlayer();

    expectRefused(await leave(player.client, gameId), "not_booked");
  });

  it("leaves once for a repeated request id", async () => {
    const { gameId, player } = await gameWithPlayer({ price_sen: 1500 });
    const saved = await booked(player.client, gameId, 4);
    const requestId = rid();

    must(await leave(player.client, gameId, requestId));
    must(await leave(player.client, gameId, requestId));

    expect(await chargesOf(saved.bookingId)).toHaveLength(2);
  });
});

describe("player writes: who and when (AC-9, AC-16)", () => {
  it("refuses book, move and leave after kickoff with game_started", async () => {
    const { gameId, player } = await gameWithPlayer();
    await booked(player.client, gameId, 2);
    await startMinutesAgo(gameId, 1);

    expectRefused(await moveMine(player.client, gameId, 3), "game_started");
    expectRefused(await leave(player.client, gameId), "game_started");
    expectRefused(await bookSpot(player.client, gameId, 5), "game_started");
  });

  it("refuses booking a cancelled game with game_not_open", async () => {
    const { gameId, owner, player } = await gameWithPlayer();
    must(
      await owner.client.schema("api").rpc("cancel_game", {
        request_id: rid(),
        game_id: gameId,
        stop_series: false,
      }),
    );

    expectRefused(await bookSpot(player.client, gameId, 1), "game_not_open");
  });

  it("refuses a blocked member with member_blocked", async () => {
    const { clubId, gameId } = await gameWithPlayer();
    const blocked = await newSignedInPerson(clubId, { status: "blocked" });

    expectRefused(await bookSpot(blocked.client, gameId, 1), "member_blocked");
  });

  it("refuses a signed in person of another club with not_a_member", async () => {
    const { gameId } = await gameWithPlayer();
    const stranger = await newSignedInPerson(await newClub());

    expectRefused(await bookSpot(stranger.client, gameId, 1), "not_a_member");
  });

  it("does not let a visitor call any booking wrapper (AC-16)", async () => {
    const { gameId } = await gameWithPlayer();
    const visitor = visitorClient();

    const results = await Promise.all([
      bookSpot(visitor, gameId, 1),
      moveMine(visitor, gameId, 1),
      leave(visitor, gameId),
      adminAdd(visitor, { game_id: gameId, slot_no: 1, walk_up_name: "X" }),
      adminRemove(visitor, rid()),
      adminMove(visitor, rid(), 1),
    ]);

    for (const result of results) {
      expect(result.error).not.toBeNull();
    }
    expect(await activeBookings(gameId)).toEqual([]);
  });

  it("answers not_signed_in once the session is signed out (AC-16)", async () => {
    const { gameId, player } = await gameWithPlayer();
    const session = await player.client.auth.getSession();
    await player.client.auth.signOut({ scope: "global" });
    const stale = clientWithToken(session.data.session?.access_token ?? "");

    expectRefused(await bookSpot(stale, gameId, 1), "not_signed_in");
  });

  it("refuses the admin wrappers for a player with not_allowed (AC-16)", async () => {
    const { clubId, gameId, player } = await gameWithPlayer();
    const other = await newSignedInPerson(clubId);
    const saved = await booked(other.client, gameId, 3);

    expectRefused(
      await adminAdd(player.client, {
        game_id: gameId,
        slot_no: 1,
        walk_up_name: "Sneaky",
      }),
      "not_allowed",
    );
    expectRefused(
      await adminMove(player.client, saved.bookingId, 5),
      "not_allowed",
    );
    expectRefused(
      await adminRemove(player.client, saved.bookingId),
      "not_allowed",
    );
    expect(await activeBookings(gameId)).toHaveLength(1);
  });
});

describe("api.admin_add_booking (AC-13)", () => {
  it("books a club player picked from the list, booked by the owner", async () => {
    const { clubId, gameId, owner } = await gameWithPlayer();
    const member = await newPerson(clubId, { signedIn: false });

    const data = must(
      await adminAdd(owner.client, {
        game_id: gameId,
        slot_no: 6,
        person_id: member.personId,
      }),
    ) as { person_id: string; existing_person: boolean };

    expect(data).toMatchObject({
      person_id: member.personId,
      existing_person: true,
    });
    expect(await activeBookings(gameId)).toMatchObject([
      { personId: member.personId, bookedBy: owner.personId, slotNo: 6 },
    ]);
  });

  it("makes a new walk up with a trimmed name as full and display name", async () => {
    const { clubId, gameId, owner } = await gameWithPlayer();

    const data = must(
      await adminAdd(owner.client, {
        game_id: gameId,
        slot_no: 2,
        walk_up_name: "  Ali Walkup  ",
      }),
    ) as { person_id: string; existing_person: boolean };

    expect(data.existing_person).toBe(false);
    const person = must(
      await system
        .from("people")
        .select("full_name, phone")
        .eq("id", data.person_id)
        .single(),
    );
    expect(person).toEqual({ full_name: "Ali Walkup", phone: null });
    const member = must(
      await system
        .from("club_members")
        .select("display_name, member_kind, role, status")
        .eq("club_id", clubId)
        .eq("person_id", data.person_id)
        .single(),
    );
    expect(member).toEqual({
      display_name: "Ali Walkup",
      member_kind: "walk_up",
      role: "player",
      status: "active",
    });
  });

  it("allows two walk ups with the same name", async () => {
    const { gameId, owner } = await gameWithPlayer();

    must(
      await adminAdd(owner.client, {
        game_id: gameId,
        slot_no: 1,
        walk_up_name: "Sam",
      }),
    );
    must(
      await adminAdd(owner.client, {
        game_id: gameId,
        slot_no: 2,
        walk_up_name: "Sam",
      }),
    );

    expect(await activeBookings(gameId)).toHaveLength(2);
  });

  it("books the person who already holds a typed phone, ignoring the typed name", async () => {
    const { clubId, gameId, owner } = await gameWithPlayer();
    const holder = await newPerson(clubId, { signedIn: false });

    const data = must(
      await adminAdd(owner.client, {
        game_id: gameId,
        slot_no: 3,
        walk_up_name: "Someone Else",
        walk_up_phone: holder.phone,
      }),
    ) as { person_id: string; existing_person: boolean };

    expect(data).toMatchObject({
      person_id: holder.personId,
      existing_person: true,
    });
  });

  it("gives a known person from another club a walk up member row", async () => {
    const { clubId, gameId, owner } = await gameWithPlayer();
    const outsider = await newPerson(await newClub(), { signedIn: false });

    const data = must(
      await adminAdd(owner.client, {
        game_id: gameId,
        slot_no: 3,
        walk_up_name: "Typed",
        walk_up_phone: outsider.phone,
      }),
    ) as { person_id: string };

    expect(data.person_id).toBe(outsider.personId);
    const member = must(
      await system
        .from("club_members")
        .select("member_kind, display_name")
        .eq("club_id", clubId)
        .eq("person_id", outsider.personId)
        .single(),
    );
    expect(member.member_kind).toBe("walk_up");
  });

  it("stores a new walk up's phone", async () => {
    const { gameId, owner } = await gameWithPlayer();
    const phone = randomPhone();

    const data = must(
      await adminAdd(owner.client, {
        game_id: gameId,
        slot_no: 4,
        walk_up_name: "With Phone",
        walk_up_phone: phone,
      }),
    ) as { person_id: string };

    const person = must(
      await system
        .from("people")
        .select("phone")
        .eq("id", data.person_id)
        .single(),
    );
    expect(person.phone).toBe(phone);
  });

  it("refuses a phone that is not E.164 with invalid_phone", async () => {
    const { gameId, owner } = await gameWithPlayer();

    expectRefused(
      await adminAdd(owner.client, {
        game_id: gameId,
        slot_no: 4,
        walk_up_name: "Bad Phone",
        walk_up_phone: "0123456789",
      }),
      "invalid_phone",
    );
  });

  it("refuses both a person and a walk up name, or neither, with invalid_input", async () => {
    const { clubId, gameId, owner } = await gameWithPlayer();
    const member = await newPerson(clubId, { signedIn: false });

    expectRefused(
      await adminAdd(owner.client, {
        game_id: gameId,
        slot_no: 1,
        person_id: member.personId,
        walk_up_name: "Both",
      }),
      "invalid_input",
    );
    expectRefused(
      await adminAdd(owner.client, { game_id: gameId, slot_no: 1 }),
      "invalid_input",
    );
  });

  it("refuses an empty or over 40 letter walk up name with invalid_input", async () => {
    const { gameId, owner } = await gameWithPlayer();

    expectRefused(
      await adminAdd(owner.client, {
        game_id: gameId,
        slot_no: 1,
        walk_up_name: "   ",
      }),
      "invalid_input",
    );
    expectRefused(
      await adminAdd(owner.client, {
        game_id: gameId,
        slot_no: 1,
        walk_up_name: "x".repeat(41),
      }),
      "invalid_input",
    );
  });

  it("refuses a blocked member with member_blocked", async () => {
    const { clubId, gameId, owner } = await gameWithPlayer();
    const blocked = await newPerson(clubId, {
      status: "blocked",
      signedIn: false,
    });

    expectRefused(
      await adminAdd(owner.client, {
        game_id: gameId,
        slot_no: 1,
        person_id: blocked.personId,
      }),
      "member_blocked",
    );
  });

  it("refuses a player already in the game with already_booked", async () => {
    const { gameId, owner, player } = await gameWithPlayer();
    await booked(player.client, gameId, 1);

    expectRefused(
      await adminAdd(owner.client, {
        game_id: gameId,
        slot_no: 2,
        person_id: player.personId,
      }),
      "already_booked",
    );
  });

  it("refuses a taken spot with spot_taken", async () => {
    const { gameId, owner, player } = await gameWithPlayer();
    await booked(player.client, gameId, 1);

    expectRefused(
      await adminAdd(owner.client, {
        game_id: gameId,
        slot_no: 1,
        walk_up_name: "Late",
      }),
      "spot_taken",
    );
  });

  it("refuses a managed player whose payer is not in the club, writing nothing", async () => {
    const { clubId, gameId, owner } = await gameWithPlayer({ price_sen: 1500 });
    const parent = must(
      await system
        .from("people")
        .insert({ full_name: "Parent Outside" })
        .select("id")
        .single(),
    );
    const child = await newPerson(clubId, {
      kind: "managed",
      signedIn: false,
      phone: null,
      responsiblePersonId: parent.id,
    });

    expectRefused(
      await adminAdd(owner.client, {
        game_id: gameId,
        slot_no: 1,
        person_id: child.personId,
      }),
      "payer_not_a_member",
    );
    expect(await activeBookings(gameId)).toEqual([]);
  });

  it("works after kickoff, and is refused once the game has ended (AC-9)", async () => {
    const { gameId, owner } = await gameWithPlayer();
    await startMinutesAgo(gameId, 1);

    must(
      await adminAdd(owner.client, {
        game_id: gameId,
        slot_no: 1,
        walk_up_name: "After",
      }),
    );

    await startMinutesAgo(gameId, 91);
    expectRefused(
      await adminAdd(owner.client, {
        game_id: gameId,
        slot_no: 2,
        walk_up_name: "Too late",
      }),
      "game_ended",
    );
  });

  it("lets a helper with the bookings power add, and not a helper without it", async () => {
    const { clubId, gameId, owner } = await gameWithPlayer();
    const withPower = await newSignedInPerson(clubId, { role: "helper" });
    const withoutPower = await newSignedInPerson(clubId, { role: "helper" });
    await grantPower(clubId, withPower.memberId, owner.personId, "bookings");
    await grantPower(clubId, withoutPower.memberId, owner.personId, "games");

    must(
      await adminAdd(withPower.client, {
        game_id: gameId,
        slot_no: 1,
        walk_up_name: "Ok",
      }),
    );
    expectRefused(
      await adminAdd(withoutPower.client, {
        game_id: gameId,
        slot_no: 2,
        walk_up_name: "No",
      }),
      "not_allowed",
    );
  });
});

describe("api.admin_move_booking (AC-14)", () => {
  async function twoBooked() {
    const setup = await gameWithPlayer({ price_sen: 1500 });
    const other = await newSignedInPerson(setup.clubId);
    const a = await booked(setup.player.client, setup.gameId, 2);
    const b = await booked(other.client, setup.gameId, 5);
    return { ...setup, other, a, b };
  }

  it("moves a booking to an open spot, keeping its id and charge", async () => {
    const { gameId, owner, a } = await twoBooked();
    const charges = await chargesOf(a.bookingId);

    const data = must(await adminMove(owner.client, a.bookingId, 10));

    expect(data).toEqual({
      booking_id: a.bookingId,
      swapped_booking_id: null,
      activity_id: expect.any(String),
    });
    expect((await bookingRow(a.bookingId)).spots.slot_no).toBe(10);
    expect(await chargesOf(a.bookingId)).toEqual(charges);
    expect(await activeBookings(gameId)).toHaveLength(2);
  });

  it("swaps two bookings when the admin names the holder they saw", async () => {
    const { owner, a, b } = await twoBooked();

    const data = must(
      await adminMove(owner.client, a.bookingId, 5, b.bookingId),
    );

    expect(data).toEqual({
      booking_id: a.bookingId,
      swapped_booking_id: b.bookingId,
      activity_id: expect.any(String),
    });
    expect((await bookingRow(a.bookingId)).spots.slot_no).toBe(5);
    expect((await bookingRow(b.bookingId)).spots.slot_no).toBe(2);
    expect((await bookingRow(a.bookingId)).status).toBe("active");
    expect((await bookingRow(b.bookingId)).status).toBe("active");
  });

  it("leaves both charges alone on a swap", async () => {
    const { owner, a, b } = await twoBooked();
    const before = [await chargesOf(a.bookingId), await chargesOf(b.bookingId)];

    must(await adminMove(owner.client, a.bookingId, 5, b.bookingId));

    expect([
      await chargesOf(a.bookingId),
      await chargesOf(b.bookingId),
    ]).toEqual(before);
  });

  it("refuses a taken spot when no holder was named, with spot_taken", async () => {
    const { owner, a } = await twoBooked();

    expectRefused(await adminMove(owner.client, a.bookingId, 5), "spot_taken");
  });

  it("refuses a swap when the spot changed hands since the admin looked", async () => {
    const { owner, a } = await twoBooked();

    expectRefused(
      await adminMove(owner.client, a.bookingId, 5, rid()),
      "spot_taken",
    );
  });

  it("refuses a booking that has ended with booking_not_found", async () => {
    const { gameId, owner, player, a } = await twoBooked();
    must(await leave(player.client, gameId));

    expectRefused(
      await adminMove(owner.client, a.bookingId, 9),
      "booking_not_found",
    );
    expectRefused(await adminMove(owner.client, rid(), 9), "booking_not_found");
  });

  it("works after kickoff and is refused once the game has ended", async () => {
    const { gameId, owner, a } = await twoBooked();
    await startMinutesAgo(gameId, 30);

    must(await adminMove(owner.client, a.bookingId, 11));

    await startMinutesAgo(gameId, 200);
    expectRefused(await adminMove(owner.client, a.bookingId, 12), "game_ended");
  });
});

describe("api.admin_remove_booking (AC-15)", () => {
  it("removes the booking, opens the spot and reverses the charge with booking_removed", async () => {
    const { gameId, owner, player } = await gameWithPlayer({ price_sen: 1500 });
    const saved = await booked(player.client, gameId, 3);

    must(await adminRemove(owner.client, saved.bookingId));

    expect((await bookingRow(saved.bookingId)).status).toBe("removed");
    expect(await activeBookings(gameId)).toEqual([]);
    const charges = await chargesOf(saved.bookingId);
    expect(charges[1]).toMatchObject({
      amount_sen: -1500,
      reason: "booking_removed",
    });
  });

  // Spec 0011 AC-10 changes spec 0006 AC-15: from kickoff Remove becomes
  // No show, so a removal is refused with game_started.
  it("is refused from kickoff with game_started, and game_ended once it has ended", async () => {
    const { clubId, gameId, owner, player } = await gameWithPlayer();
    const other = await newSignedInPerson(clubId);
    const first = await booked(player.client, gameId, 3);
    const second = await booked(other.client, gameId, 4);
    await startMinutesAgo(gameId, 30);

    expectRefused(
      await adminRemove(owner.client, first.bookingId),
      "game_started",
    );
    expect(await activeBookings(gameId)).toHaveLength(2);

    await startMinutesAgo(gameId, 200);
    expectRefused(
      await adminRemove(owner.client, second.bookingId),
      "game_ended",
    );
  });

  it("refuses removing a booking twice with booking_not_found", async () => {
    const { gameId, owner, player } = await gameWithPlayer();
    const saved = await booked(player.client, gameId, 3);
    must(await adminRemove(owner.client, saved.bookingId));

    expectRefused(
      await adminRemove(owner.client, saved.bookingId),
      "booking_not_found",
    );
  });

  it("refuses the owner of another club with not_allowed", async () => {
    const { gameId, player } = await gameWithPlayer();
    const saved = await booked(player.client, gameId, 3);
    const elsewhere = await clubWithOwner();

    expectRefused(
      await adminRemove(elsewhere.owner.client, saved.bookingId),
      "not_allowed",
    );
    expect(await activeBookings(gameId)).toHaveLength(1);
  });
});
