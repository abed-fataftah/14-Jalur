import { describe, expect, it } from "vitest";
import { systemClient } from "./clients";
import {
  SEED_CLUB_ID,
  must,
  newClub,
  newGame,
  newMember,
  randomPhone,
} from "./fixtures";

// Spec 0002: people, club members, games, spots and bookings.
const system = systemClient();

async function newAuthUserId(): Promise<string> {
  const created = await system.auth.admin.createUser({
    email: `test-${crypto.randomUUID()}@example.test`,
    email_confirm: true,
  });
  expect(created.error).toBeNull();
  return created.data.user!.id;
}

describe("people (AC-1)", () => {
  it("refuses a second person with the same phone", async () => {
    const phone = randomPhone();
    must(await system.from("people").insert({ full_name: "First", phone }));

    const second = await system
      .from("people")
      .insert({ full_name: "Second", phone });

    expect(second.error?.message).toContain("people_phone_key");
  });

  it("refuses a second person with the same sign in", async () => {
    const authUserId = await newAuthUserId();
    must(
      await system
        .from("people")
        .insert({ full_name: "First", auth_user_id: authUserId }),
    );

    const second = await system
      .from("people")
      .insert({ full_name: "Second", auth_user_id: authUserId });

    expect(second.error?.message).toContain("people_auth_user_id_key");
  });

  it("saves a person with neither a phone nor a sign in", async () => {
    const result = await system
      .from("people")
      .insert({ full_name: "Name only" })
      .select("phone, auth_user_id")
      .single();

    expect(must(result)).toEqual({ phone: null, auth_user_id: null });
  });

  it("keeps people global: the table has no club_id column", async () => {
    const result = await system.from("people").select("club_id").limit(1);

    expect(result.error).not.toBeNull();
  });

  it("refuses a second membership for the same person and club", async () => {
    const clubId = await newClub();
    const personId = await newMember(clubId);

    const second = await system.from("club_members").insert({
      club_id: clubId,
      person_id: personId,
      member_kind: "guest",
      display_name: "Again",
    });

    expect(second.error?.message).toContain("club_members_club_person_key");
  });

  it("refuses a responsible person who already has one", async () => {
    const host = must(
      await system
        .from("people")
        .insert({ full_name: "Host" })
        .select("id")
        .single(),
    );
    const guest = must(
      await system
        .from("people")
        .insert({ full_name: "Guest", responsible_person_id: host.id })
        .select("id")
        .single(),
    );

    const chained = await system
      .from("people")
      .insert({ full_name: "Guest of guest", responsible_person_id: guest.id });

    expect(chained.error?.message).toBe("invalid_input");
  });

  it("refuses giving a responsible person their own responsible person", async () => {
    const host = must(
      await system
        .from("people")
        .insert({ full_name: "Host" })
        .select("id")
        .single(),
    );
    must(
      await system
        .from("people")
        .insert({ full_name: "Guest", responsible_person_id: host.id }),
    );
    const other = must(
      await system
        .from("people")
        .insert({ full_name: "Other" })
        .select("id")
        .single(),
    );

    const update = await system
      .from("people")
      .update({ responsible_person_id: other.id })
      .eq("id", host.id);

    expect(update.error?.message).toBe("invalid_input");
  });
});

describe("member names (AC-13)", () => {
  it("refuses two account members whose names differ only in capitals", async () => {
    const clubId = await newClub();
    await newMember(clubId, { kind: "account", displayName: "Ali" });

    const second = newMember(clubId, { kind: "account", displayName: "ali" });

    await expect(second).rejects.toThrow();
  });

  it("lets two guests share a name", async () => {
    const clubId = await newClub();
    await newMember(clubId, { kind: "guest", displayName: "Ali" });

    const second = await newMember(clubId, {
      kind: "guest",
      displayName: "Ali",
    });

    expect(second).toEqual(expect.any(String));
  });
});

describe("bookings", () => {
  function booking(
    clubId: string,
    gameId: string,
    spotId: string,
    personId: string,
  ) {
    return {
      club_id: clubId,
      game_id: gameId,
      spot_id: spotId,
      person_id: personId,
    };
  }

  it("saves exactly one of two bookings for one spot made at the same moment (AC-2)", async () => {
    const clubId = await newClub();
    const { gameId, spotIds } = await newGame(clubId);
    const [first, second] = [await newMember(clubId), await newMember(clubId)];

    const results = await Promise.all([
      system
        .from("bookings")
        .insert(booking(clubId, gameId, spotIds[0], first)),
      system
        .from("bookings")
        .insert(booking(clubId, gameId, spotIds[0], second)),
    ]);

    const errors = results.map((result) => result.error).filter(Boolean);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain("bookings_active_spot_key");
  });

  it("frees the spot again once the active booking ends (AC-2)", async () => {
    const clubId = await newClub();
    const { gameId, spotIds } = await newGame(clubId);
    const first = await newMember(clubId);
    const second = await newMember(clubId);
    const held = must(
      await system
        .from("bookings")
        .insert(booking(clubId, gameId, spotIds[0], first))
        .select("id")
        .single(),
    );
    must(
      await system
        .from("bookings")
        .update({ status: "cancelled", ended_at: new Date().toISOString() })
        .eq("id", held.id),
    );

    const again = await system
      .from("bookings")
      .insert(booking(clubId, gameId, spotIds[0], second));

    expect(again.error).toBeNull();
  });

  it("refuses a second active booking for the same person in one game (AC-3)", async () => {
    const clubId = await newClub();
    const { gameId, spotIds } = await newGame(clubId);
    const personId = await newMember(clubId);
    must(
      await system
        .from("bookings")
        .insert(booking(clubId, gameId, spotIds[0], personId)),
    );

    const second = await system
      .from("bookings")
      .insert(booking(clubId, gameId, spotIds[1], personId));

    expect(second.error?.message).toContain("bookings_active_game_person_key");
  });

  it("refuses a booking whose spot belongs to another game (AC-3)", async () => {
    const clubId = await newClub();
    const game = await newGame(clubId);
    const otherGame = await newGame(clubId);
    const personId = await newMember(clubId);

    const result = await system
      .from("bookings")
      .insert(booking(clubId, game.gameId, otherGame.spotIds[0], personId));

    expect(result.error?.message).toContain("bookings_spot_game_fkey");
  });
});

describe("the seed and the club row (AC-14, AC-18)", () => {
  // The seed club is also the club you use by hand in the local app, and the
  // weekly tick adds games to it. So these tests look up the seed rows by their
  // fixed ids instead of counting everything in the club.
  const seedGameId = "00000000-0000-4000-8000-0000000000b1";
  const seedFieldId = "00000000-0000-4000-8000-0000000000f1";
  const seedPersonIds = [
    "00000000-0000-4000-8000-0000000000a1",
    "00000000-0000-4000-8000-0000000000a2",
    "00000000-0000-4000-8000-0000000000a3",
  ];
  const seedBookingIds = [
    "00000000-0000-4000-8000-0000000000c1",
    "00000000-0000-4000-8000-0000000000c2",
    "00000000-0000-4000-8000-0000000000c3",
  ];

  it("has the one club with the Kuala Lumpur time zone and ringgit", async () => {
    const club = must(
      await system
        .from("clubs")
        .select("time_zone, currency")
        .eq("id", SEED_CLUB_ID)
        .single(),
    );

    expect(club).toEqual({ time_zone: "Asia/Kuala_Lumpur", currency: "MYR" });
  });

  it("loads 3 members, 1 field, 1 game with 14 spots and 3 bookings", async () => {
    const [members, fields, games, spots, bookings] = await Promise.all([
      system
        .from("club_members")
        .select("id", { count: "exact", head: true })
        .eq("club_id", SEED_CLUB_ID)
        .in("person_id", seedPersonIds),
      system
        .from("fields")
        .select("id", { count: "exact", head: true })
        .eq("club_id", SEED_CLUB_ID)
        .eq("id", seedFieldId),
      system
        .from("games")
        .select("id", { count: "exact", head: true })
        .eq("club_id", SEED_CLUB_ID)
        .eq("id", seedGameId),
      system
        .from("spots")
        .select("id", { count: "exact", head: true })
        .eq("game_id", seedGameId),
      system
        .from("bookings")
        .select("id", { count: "exact", head: true })
        .eq("game_id", seedGameId)
        .in("id", seedBookingIds),
    ]);

    expect(members.count).toBe(3);
    expect(fields.count).toBe(1);
    expect(games.count).toBe(1);
    expect(spots.count).toBe(14);
    expect(bookings.count).toBe(3);
  });

  it("loads 3 booking charges and 1 payment, with the guest's charge on the player", async () => {
    const charges = must(
      await system
        .from("charge_states")
        .select("charge_id, person_id, payer_person_id, amount_sen")
        .eq("club_id", SEED_CLUB_ID)
        .in("booking_id", seedBookingIds),
    );
    const payments = must(
      await system
        .from("payments")
        .select("id, amount_sen, method")
        .eq("club_id", SEED_CLUB_ID)
        .in("payer_person_id", seedPersonIds)
        .eq("actor_kind", "system"),
    );

    expect(charges).toHaveLength(3);
    expect(
      payments.map(({ amount_sen, method }) => ({ amount_sen, method })),
    ).toEqual([{ amount_sen: 2000, method: "transfer" }]);
    const guestCharge = charges.find(
      (row) => row.person_id === "00000000-0000-4000-8000-0000000000a3",
    );
    expect(guestCharge?.payer_person_id).toBe(
      "00000000-0000-4000-8000-0000000000a2",
    );
    // Paid, part paid and unpaid: 0 + 1000 + 1500 left open by the seed
    // payment. Counted from its own allocations, because a payment made by
    // hand in the local app also pays the seed charges (oldest first).
    const allocations = must(
      await system
        .from("allocations")
        .select("charge_id, amount_sen")
        .eq("payment_id", payments[0]!.id),
    );
    const paidBySeed = (chargeId: string | null) =>
      allocations
        .filter((row) => row.charge_id === chargeId)
        .reduce((sum, row) => sum + row.amount_sen, 0);
    const open = charges
      .map((row) => row.amount_sen! - paidBySeed(row.charge_id))
      .sort((a, b) => a - b);
    expect(open).toEqual([0, 1000, 1500]);
  });
});
