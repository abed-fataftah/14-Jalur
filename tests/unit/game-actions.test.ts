import { beforeEach, describe, expect, it, vi } from "vitest";

// Spec 0005: the game Server Actions. The database is the boundary, so the
// Supabase client, the caller, the page cache and the event log are mocked.
// What is checked is the action's own work: Zod first, the form check
// before any database call, a visitor stopped before a wrapper (AC-15), the
// form turned into database units, and a database refusal turned into its
// named error.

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

const { addField, cancelGame, createGame, stopSeries, updateGame } =
  await import("@/features/games/actions");

const REQUEST_ID = "00000000-0000-4000-8000-000000000001";
const GAME_ID = "00000000-0000-4000-8000-0000000000b1";
const FIELD_ID = "00000000-0000-4000-8000-0000000000f1";

const FORM = {
  name: "  Friday futsal ",
  fieldId: FIELD_ID,
  localDate: "2027-01-10",
  localStart: "21:00",
  durationMinutes: 90,
  playersPerSide: 7,
  formation: "2-3-1",
  playerLimit: 16,
  price: "12.5",
  fieldCost: "",
  positionsMatter: true,
  keepersOpenHours: 24,
  repeatWeekly: true,
  paymentTiming: "first",
  holdMinutes: 120,
  cancelHours: 24,
};

beforeEach(() => {
  vi.clearAllMocks();
  getCaller.mockResolvedValue({ kind: "person", personId: "p1" });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("createGame", () => {
  it("sends the checked form in database units and gives the new game id (AC-1)", async () => {
    rpc.mockResolvedValue({
      data: { game_id: GAME_ID, series_id: "s1" },
      error: null,
    });

    const result = await createGame({ requestId: REQUEST_ID, form: FORM });

    expect(result).toEqual({ ok: true, data: { gameId: GAME_ID } });
    expect(rpc).toHaveBeenCalledWith("create_game", {
      request_id: REQUEST_ID,
      field_id: FIELD_ID,
      local_date: "2027-01-10",
      local_start: "21:00",
      duration_minutes: 90,
      players_per_side: 7,
      formation: "2-3-1",
      player_limit: 16,
      price_sen: 1250,
      positions_matter: true,
      keepers_open_hours: 24,
      repeat_weekly: true,
      field_cost_sen: undefined,
      name: "Friday futsal",
      payment_timing: "first",
      hold_minutes: 120,
      cancel_hours: 24,
    });
    expect(trackEvent).toHaveBeenCalledWith("game_created");
    expect(revalidatePath).toHaveBeenCalledWith("/");
    expect(revalidatePath).toHaveBeenCalledWith(`/g/${GAME_ID}`);
  });

  it("gives the field errors and never calls the database for a bad form (AC-3)", async () => {
    const result = await createGame({
      requestId: REQUEST_ID,
      form: { ...FORM, localDate: "", price: "RM15" },
    });

    expect(result).toEqual({
      ok: false,
      error: "form",
      fields: {
        localDate: { key: "gameForm.err.required" },
        price: { key: "gameForm.err.maxMoney" },
      },
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses a request without a uuid request id", async () => {
    const result = await createGame({ requestId: "x", form: FORM });

    expect(result).toMatchObject({ ok: false, error: "invalid_input" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("stops a visitor with not_signed_in before any wrapper (AC-15)", async () => {
    getCaller.mockResolvedValue({ kind: "visitor" });

    const result = await createGame({ requestId: REQUEST_ID, form: FORM });

    expect(result).toMatchObject({ ok: false, error: "not_signed_in" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("turns a database refusal into its named error and tracks nothing (AC-15)", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "P0001", message: "not_allowed" },
    });

    const result = await createGame({ requestId: REQUEST_ID, form: FORM });

    expect(result).toEqual({
      ok: false,
      error: "not_allowed",
      messageKey: "errors.not_allowed",
    });
    expect(trackEvent).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("shows the general message for an unexpected database error", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "57014", message: "canceling statement" },
    });

    const result = await createGame({ requestId: REQUEST_ID, form: FORM });

    expect(result).toMatchObject({ ok: false, error: "unknown" });
  });
});

describe("updateGame", () => {
  const input = {
    requestId: REQUEST_ID,
    gameId: GAME_ID,
    expectedVersion: 3,
    applyTo: "series" as const,
    form: { ...FORM, fieldCost: "80" },
  };

  it("sends the version and apply to, and gives the new version (AC-6, AC-10)", async () => {
    rpc.mockResolvedValue({
      data: { game_id: GAME_ID, version: 4 },
      error: null,
    });

    const result = await updateGame(input);

    expect(result).toEqual({ ok: true, data: { version: 4 } });
    expect(rpc).toHaveBeenCalledWith(
      "update_game",
      expect.objectContaining({
        game_id: GAME_ID,
        expected_version: 3,
        apply_to: "series",
        field_cost_sen: 8000,
      }),
    );
    expect(trackEvent).toHaveBeenCalledWith("game_updated");
  });

  it("passes a stale save on as game_changed (AC-6)", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "P0001", message: "game_changed" },
    });

    expect(await updateGame(input)).toEqual({
      ok: false,
      error: "game_changed",
      messageKey: "errors.game_changed",
    });
  });

  it("refuses an unknown apply to before the database", async () => {
    const result = await updateGame({
      ...input,
      applyTo: "all" as unknown as "this",
    });

    expect(result).toMatchObject({ ok: false, error: "invalid_input" });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("cancelGame and stopSeries", () => {
  it("cancels and can stop the weekly game too (AC-8, AC-10)", async () => {
    rpc.mockResolvedValue({ data: { game_id: GAME_ID }, error: null });

    const result = await cancelGame({
      requestId: REQUEST_ID,
      gameId: GAME_ID,
      stopSeries: true,
    });

    expect(result).toEqual({ ok: true, data: undefined });
    expect(rpc).toHaveBeenCalledWith("cancel_game", {
      request_id: REQUEST_ID,
      game_id: GAME_ID,
      stop_series: true,
    });
    expect(trackEvent).toHaveBeenCalledWith("game_cancelled");
  });

  it("passes a second cancel on as game_not_open (AC-8)", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "P0001", message: "game_not_open" },
    });

    expect(
      await cancelGame({
        requestId: REQUEST_ID,
        gameId: GAME_ID,
        stopSeries: false,
      }),
    ).toMatchObject({ ok: false, error: "game_not_open" });
  });

  it("stops a series and passes series_not_running on", async () => {
    rpc.mockResolvedValueOnce({ data: { series_id: "s1" }, error: null });
    rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "P0001", message: "series_not_running" },
    });

    expect(
      await stopSeries({ requestId: REQUEST_ID, gameId: GAME_ID }),
    ).toEqual({ ok: true, data: undefined });
    expect(
      await stopSeries({ requestId: REQUEST_ID, gameId: GAME_ID }),
    ).toMatchObject({ ok: false, error: "series_not_running" });
  });

  it("stops a visitor before cancelling (AC-15)", async () => {
    getCaller.mockResolvedValue({ kind: "visitor" });

    expect(
      await cancelGame({
        requestId: REQUEST_ID,
        gameId: GAME_ID,
        stopSeries: false,
      }),
    ).toMatchObject({ ok: false, error: "not_signed_in" });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("addField (AC-5)", () => {
  it("sends an empty address and map link as not set, and gives the new field", async () => {
    rpc.mockResolvedValue({
      data: { field_id: FIELD_ID, name: "Futsal Arena" },
      error: null,
    });

    const result = await addField({
      requestId: REQUEST_ID,
      name: " Futsal Arena ",
      address: "",
      mapUrl: "",
    });

    expect(result).toEqual({
      ok: true,
      data: { fieldId: FIELD_ID, name: "Futsal Arena" },
    });
    expect(rpc).toHaveBeenCalledWith("add_field", {
      request_id: REQUEST_ID,
      name: "Futsal Arena",
      address: undefined,
      map_url: undefined,
    });
  });

  it("refuses an http map link before the database", async () => {
    const result = await addField({
      requestId: REQUEST_ID,
      name: "Futsal Arena",
      address: "",
      mapUrl: "http://x",
    });

    expect(result).toMatchObject({ ok: false, error: "invalid_input" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("passes a taken name on as field_name_taken", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "P0001", message: "field_name_taken" },
    });

    expect(
      await addField({
        requestId: REQUEST_ID,
        name: "seed field",
        address: "",
        mapUrl: "",
      }),
    ).toEqual({
      ok: false,
      error: "field_name_taken",
      messageKey: "errors.field_name_taken",
    });
  });
});
