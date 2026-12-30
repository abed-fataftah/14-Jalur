import { beforeEach, describe, expect, it, vi } from "vitest";

// Spec 0011: the cancellations Server Actions. The database is the boundary,
// so the Supabase client, the caller, the page cache and the event log are
// mocked. What is checked is the action's own work: Zod first, a visitor
// stopped before any wrapper, the input turned into the wrapper's arguments,
// the pages refreshed, and a database refusal turned into its named error.

const rpc = vi.fn();
const getCaller = vi.fn();
const revalidatePath = vi.fn();
const trackEvent = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/auth/caller", () => ({ getCaller }));
vi.mock("@/lib/track", () => ({ trackEvent }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ rpc }),
}));

const {
  answerHandover,
  clearNoShow,
  letOff,
  markNoShow,
  offerSpot,
  saveCancelSettings,
  stopGame,
  withdrawHandover,
} = await import("@/features/cancellations/actions");

const REQUEST_ID = "00000000-0000-4000-8000-000000000001";
const GAME_ID = "00000000-0000-4000-8000-0000000000b1";
const BOOKING_ID = "00000000-0000-4000-8000-0000000000d1";
const PERSON_ID = "00000000-0000-4000-8000-0000000000c1";
const HANDOVER_ID = "00000000-0000-4000-8000-0000000000e1";
const ACTIVITY_ID = "00000000-0000-4000-8000-0000000000a9";

/** A business refusal as PostgREST gives it. */
function refused(name: string) {
  return { data: null, error: { code: "P0001", message: name } };
}

function saved(data: Record<string, unknown> = { activity_id: ACTIVITY_ID }) {
  return { data, error: null };
}

/** The three pages a change to a game's bookings or money refreshes. */
function expectGameRefreshed(): void {
  expect(revalidatePath).toHaveBeenCalledWith(`/admin/games/${GAME_ID}`);
  expect(revalidatePath).toHaveBeenCalledWith(`/g/${GAME_ID}`);
  expect(revalidatePath).toHaveBeenCalledWith("/admin/payments");
}

beforeEach(() => {
  vi.clearAllMocks();
  getCaller.mockResolvedValue({ kind: "person", personId: PERSON_ID });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("saveCancelSettings (AC-32)", () => {
  const input = {
    requestId: REQUEST_ID,
    settings: {
      cancelHours: 6,
      lateRule: "part" as const,
      latePartPercent: 40,
      handOverOn: true,
    },
  };

  it("saves the four settings and refreshes the settings page", async () => {
    rpc.mockResolvedValue(saved());

    const result = await saveCancelSettings(input);

    expect(result).toEqual({ ok: true, data: { activityId: ACTIVITY_ID } });
    expect(rpc).toHaveBeenCalledWith("save_cancel_settings", {
      request_id: REQUEST_ID,
      cancel_hours: 6,
      late_rule: "part",
      late_part_percent: 40,
      hand_over_on: true,
    });
    expect(trackEvent).toHaveBeenCalledWith("cancel_settings_saved");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/settings/payments");
  });

  it("stops hours above 168 before the database", async () => {
    const result = await saveCancelSettings({
      ...input,
      settings: { ...input.settings, cancelHours: 169 },
    });

    expect(result).toMatchObject({ ok: false, error: "invalid_input" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("passes a helper's refusal on as not_allowed", async () => {
    rpc.mockResolvedValue(refused("not_allowed"));

    const result = await saveCancelSettings(input);

    expect(result).toMatchObject({ ok: false, error: "not_allowed" });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("reads a write that changed nothing as no activity", async () => {
    rpc.mockResolvedValue(saved({ activity_id: null }));

    const result = await saveCancelSettings(input);

    expect(result).toEqual({ ok: true, data: { activityId: undefined } });
  });
});

describe("markNoShow and clearNoShow (AC-10, AC-11)", () => {
  const input = {
    requestId: REQUEST_ID,
    gameId: GAME_ID,
    bookingId: BOOKING_ID,
  };

  it("marks with still owes passed through, and refreshes the game", async () => {
    rpc.mockResolvedValue(saved());

    const result = await markNoShow({ ...input, stillOwes: false });

    expect(result).toEqual({ ok: true, data: { activityId: ACTIVITY_ID } });
    expect(rpc).toHaveBeenCalledWith("mark_no_show", {
      request_id: REQUEST_ID,
      booking_id: BOOKING_ID,
      still_owes: false,
    });
    expect(trackEvent).toHaveBeenCalledWith("no_show_marked");
    expectGameRefreshed();
  });

  it("clears a mark", async () => {
    rpc.mockResolvedValue(saved());

    const result = await clearNoShow(input);

    expect(result.ok).toBe(true);
    expect(rpc).toHaveBeenCalledWith("clear_no_show", {
      request_id: REQUEST_ID,
      booking_id: BOOKING_ID,
    });
    expect(trackEvent).toHaveBeenCalledWith("no_show_cleared");
    expectGameRefreshed();
  });

  it("stops a visitor before the wrapper", async () => {
    getCaller.mockResolvedValue({ kind: "visitor" });

    const marked = await markNoShow({ ...input, stillOwes: true });
    const cleared = await clearNoShow(input);

    expect(marked).toMatchObject({ ok: false, error: "not_signed_in" });
    expect(cleared).toMatchObject({ ok: false, error: "not_signed_in" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    "own_mark_not_allowed",
    "game_not_started",
    "mark_window_closed",
  ] as const)("passes %s on with its message", async (name) => {
    rpc.mockResolvedValue(refused(name));

    const result = await markNoShow({ ...input, stillOwes: true });

    expect(result).toEqual({
      ok: false,
      error: name,
      messageKey: `errors.${name}`,
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("letOff (AC-12)", () => {
  const input = {
    requestId: REQUEST_ID,
    gameId: GAME_ID,
    bookingId: BOOKING_ID,
    reason: "  Family emergency ",
  };

  it("sends the trimmed reason and refreshes the game", async () => {
    rpc.mockResolvedValue(saved());

    const result = await letOff(input);

    expect(result.ok).toBe(true);
    expect(rpc).toHaveBeenCalledWith("let_off", {
      request_id: REQUEST_ID,
      booking_id: BOOKING_ID,
      reason: "Family emergency",
    });
    expect(trackEvent).toHaveBeenCalledWith("charge_let_off");
    expectGameRefreshed();
  });

  it("asks for a reason when it is empty", async () => {
    const result = await letOff({ ...input, reason: "   " });

    expect(result).toMatchObject({ ok: false, error: "reason_required" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("calls a reason over 200 characters invalid input", async () => {
    const result = await letOff({ ...input, reason: "a".repeat(201) });

    expect(result).toMatchObject({ ok: false, error: "invalid_input" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("passes own_payment_not_allowed on", async () => {
    rpc.mockResolvedValue(refused("own_payment_not_allowed"));

    const result = await letOff(input);

    expect(result).toMatchObject({
      ok: false,
      error: "own_payment_not_allowed",
    });
  });
});

describe("stopGame (AC-16, AC-17)", () => {
  const input = {
    requestId: REQUEST_ID,
    gameId: GAME_ID,
    version: 4,
    priceSen: 500,
  };

  it("sends the version it saw and gives how many charges changed", async () => {
    rpc.mockResolvedValue(
      saved({ activity_id: ACTIVITY_ID, changed_count: 3 }),
    );

    const result = await stopGame(input);

    expect(result).toEqual({
      ok: true,
      data: { activityId: ACTIVITY_ID, changedCount: 3 },
    });
    expect(rpc).toHaveBeenCalledWith("stop_game", {
      request_id: REQUEST_ID,
      game_id: GAME_ID,
      expected_version: 4,
      price_sen: 500,
    });
    expect(trackEvent).toHaveBeenCalledWith("game_stopped");
    expectGameRefreshed();
  });

  it("counts 0 changed when the answer has no count", async () => {
    rpc.mockResolvedValue(saved({ activity_id: ACTIVITY_ID }));

    const result = await stopGame(input);

    expect(result).toMatchObject({ ok: true, data: { changedCount: 0 } });
  });

  it("refuses a minus price before the database", async () => {
    const result = await stopGame({ ...input, priceSen: -1 });

    expect(result).toMatchObject({ ok: false, error: "invalid_input" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("passes a stale window on as game_changed", async () => {
    rpc.mockResolvedValue(refused("game_changed"));

    const result = await stopGame(input);

    expect(result).toMatchObject({ ok: false, error: "game_changed" });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("hand overs (AC-25, AC-26)", () => {
  it("offers the spot to the picked person and refreshes the game page", async () => {
    rpc.mockResolvedValue(saved());

    const result = await offerSpot({
      requestId: REQUEST_ID,
      gameId: GAME_ID,
      toPersonId: PERSON_ID,
    });

    expect(result.ok).toBe(true);
    expect(rpc).toHaveBeenCalledWith("offer_spot", {
      request_id: REQUEST_ID,
      game_id: GAME_ID,
      to_person_id: PERSON_ID,
    });
    expect(trackEvent).toHaveBeenCalledWith("handover_offered");
    expect(revalidatePath).toHaveBeenCalledWith(`/g/${GAME_ID}`);
  });

  it.each(["hand_over_off", "already_offered", "too_many_handovers"] as const)(
    "passes %s on from an offer",
    async (name) => {
      rpc.mockResolvedValue(refused(name));

      const result = await offerSpot({
        requestId: REQUEST_ID,
        gameId: GAME_ID,
        toPersonId: PERSON_ID,
      });

      expect(result).toMatchObject({ ok: false, error: name });
    },
  );

  it("takes an offer back", async () => {
    rpc.mockResolvedValue(saved());

    const result = await withdrawHandover({
      requestId: REQUEST_ID,
      gameId: GAME_ID,
      handoverId: HANDOVER_ID,
    });

    expect(result.ok).toBe(true);
    expect(rpc).toHaveBeenCalledWith("withdraw_handover", {
      request_id: REQUEST_ID,
      handover_id: HANDOVER_ID,
    });
    expect(trackEvent).toHaveBeenCalledWith("handover_withdrawn");
  });

  it("accepts an offer, refreshing the game and the games list", async () => {
    rpc.mockResolvedValue(saved());

    const result = await answerHandover({
      requestId: REQUEST_ID,
      gameId: GAME_ID,
      handoverId: HANDOVER_ID,
      accept: true,
    });

    expect(result.ok).toBe(true);
    expect(rpc).toHaveBeenCalledWith("answer_handover", {
      request_id: REQUEST_ID,
      handover_id: HANDOVER_ID,
      accept: true,
    });
    expect(trackEvent).toHaveBeenCalledWith("handover_answered", {
      answer: "yes",
    });
    expectGameRefreshed();
    expect(revalidatePath).toHaveBeenCalledWith("/");
  });

  it("logs a no as a no", async () => {
    rpc.mockResolvedValue(saved());

    await answerHandover({
      requestId: REQUEST_ID,
      gameId: GAME_ID,
      handoverId: HANDOVER_ID,
      accept: false,
    });

    expect(trackEvent).toHaveBeenCalledWith("handover_answered", {
      answer: "no",
    });
  });

  it("passes an ended offer on as handover_ended", async () => {
    rpc.mockResolvedValue(refused("handover_ended"));

    const result = await answerHandover({
      requestId: REQUEST_ID,
      gameId: GAME_ID,
      handoverId: HANDOVER_ID,
      accept: true,
    });

    expect(result).toMatchObject({ ok: false, error: "handover_ended" });
  });

  it("stops a visitor before any hand over wrapper", async () => {
    getCaller.mockResolvedValue({ kind: "visitor" });

    const results = [
      await offerSpot({
        requestId: REQUEST_ID,
        gameId: GAME_ID,
        toPersonId: PERSON_ID,
      }),
      await withdrawHandover({
        requestId: REQUEST_ID,
        gameId: GAME_ID,
        handoverId: HANDOVER_ID,
      }),
      await answerHandover({
        requestId: REQUEST_ID,
        gameId: GAME_ID,
        handoverId: HANDOVER_ID,
        accept: true,
      }),
    ];

    expect(results.map((result) => result.ok)).toEqual([false, false, false]);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("a name the app does not know", () => {
  it("shows the general message", async () => {
    rpc.mockResolvedValue(refused("something_new"));

    const result = await markNoShow({
      requestId: REQUEST_ID,
      gameId: GAME_ID,
      bookingId: BOOKING_ID,
      stillOwes: true,
    });

    expect(result).toMatchObject({
      ok: false,
      error: "unknown",
      messageKey: "errors.general",
    });
  });
});
