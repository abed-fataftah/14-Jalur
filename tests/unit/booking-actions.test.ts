import { beforeEach, describe, expect, it, vi } from "vitest";

// Spec 0006: the booking Server Actions. The database is the boundary, so the
// Supabase client, the caller, the club's phone settings, the phone lookup,
// the page cache and the event log are mocked. What is checked is the
// action's own work: Zod first, a visitor stopped before any wrapper
// (AC-16), the input turned into wrapper arguments, the result read back,
// and a database refusal turned into its named error.

const rpc = vi.fn();
const getCaller = vi.fn();
const revalidatePath = vi.fn();
const trackEvent = vi.fn();
const getSignInSettings = vi.fn();
const findMemberByPhone = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/auth/caller", () => ({ getCaller }));
vi.mock("@/lib/track", () => ({ trackEvent }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ rpc }),
}));
vi.mock("@/features/sign-in/queries", () => ({ getSignInSettings }));
vi.mock("@/features/booking/queries", () => ({ findMemberByPhone }));

const {
  addPlayer,
  bookSpot,
  leaveGame,
  lookUpPhone,
  moveBooking,
  moveSpot,
  removeBooking,
} = await import("@/features/booking/actions");

const REQUEST_ID = "00000000-0000-4000-8000-000000000001";
const GAME_ID = "00000000-0000-4000-8000-0000000000b1";
const BOOKING_ID = "00000000-0000-4000-8000-0000000000d1";
const OTHER_BOOKING_ID = "00000000-0000-4000-8000-0000000000d2";
const PERSON_ID = "00000000-0000-4000-8000-0000000000c1";
const ACTIVITY_ID = "00000000-0000-4000-8000-0000000000e1";

function refused(name: string) {
  return { data: null, error: { code: "P0001", message: name } };
}

beforeEach(() => {
  vi.clearAllMocks();
  getCaller.mockResolvedValue({ kind: "person", personId: "p1" });
  getSignInSettings.mockResolvedValue({ allowedCountries: ["MY"] });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("bookSpot (AC-2, AC-3, AC-8)", () => {
  it("books the picked slot and gives the booking and slot saved", async () => {
    rpc.mockResolvedValue({
      data: { booking_id: BOOKING_ID, slot_no: 5 },
      error: null,
    });

    const result = await bookSpot({
      requestId: REQUEST_ID,
      gameId: GAME_ID,
      slotNo: 5,
    });

    expect(result).toEqual({
      ok: true,
      data: { bookingId: BOOKING_ID, slotNo: 5 },
    });
    expect(rpc).toHaveBeenCalledWith("book_spot", {
      request_id: REQUEST_ID,
      game_id: GAME_ID,
      slot_no: 5,
    });
    expect(trackEvent).toHaveBeenCalledWith("booking_saved");
    expect(revalidatePath).toHaveBeenCalledWith(`/g/${GAME_ID}`);
    expect(revalidatePath).toHaveBeenCalledWith(`/admin/games/${GAME_ID}`);
  });

  it("sends no slot when none is picked, so Postgres picks (AC-3)", async () => {
    rpc.mockResolvedValue({
      data: { booking_id: BOOKING_ID, slot_no: 2 },
      error: null,
    });

    const result = await bookSpot({ requestId: REQUEST_ID, gameId: GAME_ID });

    expect(rpc).toHaveBeenCalledWith("book_spot", {
      request_id: REQUEST_ID,
      game_id: GAME_ID,
      slot_no: undefined,
    });
    expect(result).toMatchObject({ ok: true, data: { slotNo: 2 } });
  });

  it("sends the same request id again on Retry (AC-8)", async () => {
    rpc.mockResolvedValue({
      data: { booking_id: BOOKING_ID, slot_no: 5 },
      error: null,
    });
    const input = { requestId: REQUEST_ID, gameId: GAME_ID, slotNo: 5 };

    await bookSpot(input);
    await bookSpot(input);

    expect(rpc.mock.calls.map(([, args]) => args.request_id)).toEqual([
      REQUEST_ID,
      REQUEST_ID,
    ]);
  });

  it("turns a lost race into spot_taken (AC-7)", async () => {
    rpc.mockResolvedValue(refused("spot_taken"));

    const result = await bookSpot({
      requestId: REQUEST_ID,
      gameId: GAME_ID,
      slotNo: 5,
    });

    expect(result).toEqual({
      ok: false,
      error: "spot_taken",
      messageKey: "errors.spot_taken",
    });
    expect(trackEvent).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses a bad slot before any database call", async () => {
    const result = await bookSpot({
      requestId: REQUEST_ID,
      gameId: GAME_ID,
      slotNo: 0,
    });

    expect(result).toMatchObject({ ok: false, error: "invalid_input" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("stops a visitor with not_signed_in before any wrapper (AC-16)", async () => {
    getCaller.mockResolvedValue({ kind: "visitor" });

    const result = await bookSpot({
      requestId: REQUEST_ID,
      gameId: GAME_ID,
      slotNo: 5,
    });

    expect(result).toMatchObject({ ok: false, error: "not_signed_in" });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("moveSpot (AC-5)", () => {
  it("moves to the slot and gives the same booking", async () => {
    rpc.mockResolvedValue({
      data: { booking_id: BOOKING_ID, slot_no: 9 },
      error: null,
    });

    const result = await moveSpot({
      requestId: REQUEST_ID,
      gameId: GAME_ID,
      slotNo: 9,
    });

    expect(result).toEqual({
      ok: true,
      data: { bookingId: BOOKING_ID, slotNo: 9 },
    });
    expect(rpc).toHaveBeenCalledWith("move_my_booking", {
      request_id: REQUEST_ID,
      game_id: GAME_ID,
      slot_no: 9,
    });
    expect(trackEvent).toHaveBeenCalledWith("booking_moved");
  });

  it("turns a held keeper spot into keeper_spot_held (AC-4)", async () => {
    rpc.mockResolvedValue(refused("keeper_spot_held"));

    const result = await moveSpot({
      requestId: REQUEST_ID,
      gameId: GAME_ID,
      slotNo: 1,
    });

    expect(result).toMatchObject({ ok: false, error: "keeper_spot_held" });
  });

  it("stops a visitor before any wrapper (AC-16)", async () => {
    getCaller.mockResolvedValue({ kind: "visitor" });

    const result = await moveSpot({
      requestId: REQUEST_ID,
      gameId: GAME_ID,
      slotNo: 9,
    });

    expect(result).toMatchObject({ ok: false, error: "not_signed_in" });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("leaveGame (AC-6)", () => {
  it("leaves and refreshes the game pages", async () => {
    rpc.mockResolvedValue({ data: { booking_id: BOOKING_ID }, error: null });

    const result = await leaveGame({ requestId: REQUEST_ID, gameId: GAME_ID });

    expect(result).toEqual({ ok: true, data: { late: false, owesSen: 0 } });
    expect(rpc).toHaveBeenCalledWith("leave_game", {
      request_id: REQUEST_ID,
      game_id: GAME_ID,
      accept_late: false,
    });
    expect(trackEvent).toHaveBeenCalledWith("booking_left");
    expect(revalidatePath).toHaveBeenCalledWith(`/g/${GAME_ID}`);
  });

  it("turns a leave after kickoff into game_started (AC-9)", async () => {
    rpc.mockResolvedValue(refused("game_started"));

    const result = await leaveGame({ requestId: REQUEST_ID, gameId: GAME_ID });

    expect(result).toMatchObject({ ok: false, error: "game_started" });
  });

  it("stops a visitor before any wrapper (AC-16)", async () => {
    getCaller.mockResolvedValue({ kind: "visitor" });

    expect(
      await leaveGame({ requestId: REQUEST_ID, gameId: GAME_ID }),
    ).toMatchObject({ ok: false, error: "not_signed_in" });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("addPlayer (AC-13)", () => {
  const base = { requestId: REQUEST_ID, gameId: GAME_ID, slotNo: 3 };

  it("adds a club player picked from the list", async () => {
    rpc.mockResolvedValue({
      data: {
        booking_id: BOOKING_ID,
        person_id: PERSON_ID,
        existing_person: true,
      },
      error: null,
    });

    const result = await addPlayer({ ...base, personId: PERSON_ID });

    expect(result).toEqual({
      ok: true,
      data: {
        bookingId: BOOKING_ID,
        personId: PERSON_ID,
        existingPerson: true,
      },
    });
    expect(rpc).toHaveBeenCalledWith("admin_add_booking", {
      request_id: REQUEST_ID,
      game_id: GAME_ID,
      slot_no: 3,
      person_id: PERSON_ID,
      walk_up_name: undefined,
      walk_up_phone: undefined,
    });
    expect(trackEvent).toHaveBeenCalledWith("walkup_added");
  });

  it("sends a typed phone as E.164, checked against the club's countries", async () => {
    rpc.mockResolvedValue({
      data: {
        booking_id: BOOKING_ID,
        person_id: PERSON_ID,
        existing_person: false,
      },
      error: null,
    });

    const result = await addPlayer({
      ...base,
      walkUpName: "  Ali  ",
      phone: { country: "MY", nationalNumber: "12-345 6789" },
    });

    expect(rpc).toHaveBeenCalledWith(
      "admin_add_booking",
      expect.objectContaining({
        walk_up_name: "Ali",
        walk_up_phone: "+60123456789",
      }),
    );
    expect(result).toMatchObject({ ok: true, data: { existingPerson: false } });
  });

  it("refuses a phone from a country the club does not allow, before any database call", async () => {
    const result = await addPlayer({
      ...base,
      walkUpName: "Ali",
      phone: { country: "SG", nationalNumber: "81234567" },
    });

    expect(result).toMatchObject({ ok: false, error: "country_not_allowed" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses a number that is not a mobile, before any database call", async () => {
    const result = await addPlayer({
      ...base,
      walkUpName: "Ali",
      phone: { country: "MY", nationalNumber: "12" },
    });

    expect(result.ok).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses both a player and a walk up name", async () => {
    const result = await addPlayer({
      ...base,
      personId: PERSON_ID,
      walkUpName: "Ali",
    });

    expect(result).toMatchObject({ ok: false, error: "invalid_input" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("turns a payer outside the club into payer_not_a_member", async () => {
    rpc.mockResolvedValue(refused("payer_not_a_member"));

    const result = await addPlayer({ ...base, personId: PERSON_ID });

    expect(result).toEqual({
      ok: false,
      error: "payer_not_a_member",
      messageKey: "errors.payer_not_a_member",
    });
  });

  it("turns a refused helper into not_allowed", async () => {
    rpc.mockResolvedValue(refused("not_allowed"));

    expect(await addPlayer({ ...base, walkUpName: "Ali" })).toMatchObject({
      ok: false,
      error: "not_allowed",
    });
  });

  it("stops a visitor before any wrapper (AC-16)", async () => {
    getCaller.mockResolvedValue({ kind: "visitor" });

    expect(await addPlayer({ ...base, walkUpName: "Ali" })).toMatchObject({
      ok: false,
      error: "not_signed_in",
    });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("lookUpPhone (AC-13)", () => {
  it("names the person who holds the number", async () => {
    findMemberByPhone.mockResolvedValue({
      personId: PERSON_ID,
      displayName: "Siti",
    });

    const result = await lookUpPhone({
      country: "MY",
      nationalNumber: "123456789",
    });

    expect(result).toEqual({ ok: true, data: { displayName: "Siti" } });
    expect(findMemberByPhone).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "person" }),
      "+60123456789",
    );
  });

  it("gives nothing when no one holds the number", async () => {
    findMemberByPhone.mockResolvedValue(undefined);

    expect(
      await lookUpPhone({ country: "MY", nationalNumber: "123456789" }),
    ).toEqual({ ok: true, data: undefined });
  });

  it("never gives the person id to the browser", async () => {
    findMemberByPhone.mockResolvedValue({
      personId: PERSON_ID,
      displayName: "Siti",
    });

    const result = await lookUpPhone({
      country: "MY",
      nationalNumber: "123456789",
    });

    expect(JSON.stringify(result)).not.toContain(PERSON_ID);
  });

  it("refuses a malformed country with invalid_phone", async () => {
    expect(
      await lookUpPhone({ country: "my", nationalNumber: "123456789" }),
    ).toMatchObject({ ok: false, error: "invalid_phone" });
    expect(findMemberByPhone).not.toHaveBeenCalled();
  });

  it("stops a visitor before any lookup", async () => {
    getCaller.mockResolvedValue({ kind: "visitor" });

    expect(
      await lookUpPhone({ country: "MY", nationalNumber: "123456789" }),
    ).toMatchObject({ ok: false, error: "not_signed_in" });
    expect(findMemberByPhone).not.toHaveBeenCalled();
  });
});

describe("moveBooking (AC-14)", () => {
  const base = {
    requestId: REQUEST_ID,
    gameId: GAME_ID,
    bookingId: BOOKING_ID,
    slotNo: 6,
  };

  it("says a plain move did not swap", async () => {
    rpc.mockResolvedValue({
      data: { booking_id: BOOKING_ID, swapped_booking_id: null },
      error: null,
    });

    const result = await moveBooking(base);

    expect(result).toEqual({ ok: true, data: { swapped: false } });
    expect(rpc).toHaveBeenCalledWith("admin_move_booking", {
      request_id: REQUEST_ID,
      booking_id: BOOKING_ID,
      slot_no: 6,
      expected_holder_booking_id: undefined,
    });
    expect(trackEvent).toHaveBeenCalledWith("booking_admin_moved");
  });

  it("sends the holder the admin saw and says it swapped", async () => {
    rpc.mockResolvedValue({
      data: { booking_id: BOOKING_ID, swapped_booking_id: OTHER_BOOKING_ID },
      error: null,
    });

    const result = await moveBooking({
      ...base,
      expectedHolderBookingId: OTHER_BOOKING_ID,
    });

    expect(result).toEqual({ ok: true, data: { swapped: true } });
    expect(rpc).toHaveBeenCalledWith(
      "admin_move_booking",
      expect.objectContaining({
        expected_holder_booking_id: OTHER_BOOKING_ID,
      }),
    );
  });

  it("turns a game past its end into game_ended", async () => {
    rpc.mockResolvedValue(refused("game_ended"));

    expect(await moveBooking(base)).toMatchObject({
      ok: false,
      error: "game_ended",
    });
  });

  it("stops a visitor before any wrapper (AC-16)", async () => {
    getCaller.mockResolvedValue({ kind: "visitor" });

    expect(await moveBooking(base)).toMatchObject({
      ok: false,
      error: "not_signed_in",
    });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("removeBooking (AC-15)", () => {
  const base = {
    requestId: REQUEST_ID,
    gameId: GAME_ID,
    bookingId: BOOKING_ID,
  };

  it("removes and refreshes the owner view", async () => {
    rpc.mockResolvedValue({
      data: { booking_id: BOOKING_ID, activity_id: ACTIVITY_ID },
      error: null,
    });

    const result = await removeBooking(base);

    expect(result).toEqual({ ok: true, data: { activityId: ACTIVITY_ID } });
    expect(rpc).toHaveBeenCalledWith("admin_remove_booking", {
      request_id: REQUEST_ID,
      booking_id: BOOKING_ID,
      dropped_late: false,
    });
    expect(trackEvent).toHaveBeenCalledWith("booking_removed");
    expect(revalidatePath).toHaveBeenCalledWith(`/admin/games/${GAME_ID}`);
  });

  it("turns an ended booking into booking_not_found", async () => {
    rpc.mockResolvedValue(refused("booking_not_found"));

    expect(await removeBooking(base)).toMatchObject({
      ok: false,
      error: "booking_not_found",
    });
  });

  it("refuses a booking id that is not a uuid", async () => {
    expect(await removeBooking({ ...base, bookingId: "b" })).toMatchObject({
      ok: false,
      error: "invalid_input",
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("stops a visitor before any wrapper (AC-16)", async () => {
    getCaller.mockResolvedValue({ kind: "visitor" });

    expect(await removeBooking(base)).toMatchObject({
      ok: false,
      error: "not_signed_in",
    });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("using an offered spot (spec 0010, AC-21)", () => {
  it("hands the offer the admin saw to the add and to the move", async () => {
    const expectedOfferId = "00000000-0000-4000-8000-0000000000f1";
    rpc.mockResolvedValue(refused("spot_offered"));
    const base = { requestId: REQUEST_ID, gameId: GAME_ID, slotNo: 3 };

    const added = await addPlayer({
      ...base,
      personId: PERSON_ID,
      expectedOfferId,
    });
    const moved = await moveBooking({
      ...base,
      bookingId: BOOKING_ID,
      expectedOfferId,
    });

    expect(rpc.mock.calls).toEqual([
      [
        "admin_add_booking",
        expect.objectContaining({ expected_offer_id: expectedOfferId }),
      ],
      [
        "admin_move_booking",
        expect.objectContaining({ expected_offer_id: expectedOfferId }),
      ],
    ]);
    expect(added).toMatchObject({ ok: false, error: "spot_offered" });
    expect(moved).toMatchObject({ ok: false, error: "spot_offered" });
  });
});
