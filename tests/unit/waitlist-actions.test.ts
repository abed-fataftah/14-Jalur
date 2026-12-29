import { beforeEach, describe, expect, it, vi } from "vitest";

// Spec 0010: the waitlist Server Actions. The database is the boundary, so
// it, the caller and the page cache are mocked, as in booking-actions.test.ts.
// The rules themselves run for real in tests/db/waitlist-*.test.ts.

const rpc = vi.fn();
const getCaller = vi.fn();
const revalidatePath = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/auth/caller", () => ({ getCaller }));
vi.mock("@/lib/track", () => ({ trackEvent: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ rpc }),
}));
vi.mock("@/features/sign-in/queries", () => ({
  getSignInSettings: async () => ({ allowedCountries: ["MY"] }),
}));

const actions = await import("@/features/waitlist/actions");

const requestId = "00000000-0000-4000-8000-000000000001";
const gameId = "00000000-0000-4000-8000-0000000000b1";
const entryId = "00000000-0000-4000-8000-0000000000f1";
const beforeEntryId = "00000000-0000-4000-8000-0000000000f2";
const personId = "00000000-0000-4000-8000-0000000000c1";
const activityId = "00000000-0000-4000-8000-0000000000e1";
const settings = { offerMinutes: 30, rushHours: 4 };

beforeEach(() => {
  vi.clearAllMocks();
  getCaller.mockResolvedValue({ kind: "person", personId: "p1" });
  rpc.mockResolvedValue({
    data: { activity_id: activityId, existing_person: true },
    error: null,
  });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

/** Each action with good input, its wrapper and what the wrapper is sent. */
const CASES = [
  [
    "joinWaitlist",
    () => actions.joinWaitlist({ requestId, gameId }),
    "join_waitlist",
    { request_id: requestId, game_id: gameId },
    undefined,
  ],
  [
    "leaveWaitlist",
    () => actions.leaveWaitlist({ requestId, gameId }),
    "leave_waitlist",
    { request_id: requestId, game_id: gameId },
    undefined,
  ],
  [
    "addWaiting",
    () => actions.addWaiting({ requestId, gameId, personId }),
    "admin_add_waiting",
    { request_id: requestId, game_id: gameId, person_id: personId },
    { existingPerson: true, activityId },
  ],
  [
    "moveWaiting",
    () => actions.moveWaiting({ requestId, gameId, entryId, beforeEntryId }),
    "admin_move_waiting",
    {
      request_id: requestId,
      entry_id: entryId,
      before_entry_id: beforeEntryId,
    },
    undefined,
  ],
  [
    "removeWaiting",
    () => actions.removeWaiting({ requestId, gameId, entryId }),
    "admin_remove_waiting",
    { request_id: requestId, entry_id: entryId },
    { activityId },
  ],
] as const;

describe("the game's waitlist actions (AC-1, AC-2, AC-18 to AC-20)", () => {
  it.each(CASES)(
    "%s calls its wrapper and refreshes the game's pages",
    async (_, act, wrapper, args, data) => {
      expect(await act()).toEqual({ ok: true, data });
      expect(rpc).toHaveBeenCalledExactlyOnceWith(
        wrapper,
        expect.objectContaining(args),
      );
      expect(revalidatePath.mock.calls.flat()).toEqual([
        "/",
        `/g/${gameId}`,
        `/admin/games/${gameId}`,
      ]);
    },
  );

  it.each(CASES)("%s stops a visitor before the database", async (_, act) => {
    getCaller.mockResolvedValue({ kind: "visitor" });

    expect(await act()).toMatchObject({ ok: false, error: "not_signed_in" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(CASES)("%s gives back a named refusal", async (_, act) => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "P0001", message: "game_started" },
    });

    expect(await act()).toMatchObject({ ok: false, error: "game_started" });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses an id that is not a uuid before the database", async () => {
    const bad = "x";
    const results = await Promise.all([
      actions.joinWaitlist({ requestId, gameId: bad }),
      actions.leaveWaitlist({ requestId: bad, gameId }),
      actions.moveWaiting({ requestId, gameId, entryId: bad }),
      actions.removeWaiting({ requestId, gameId, entryId: bad }),
      actions.addWaiting({ requestId, gameId }),
    ]);

    expect(results.map((result) => !result.ok && result.error)).toEqual(
      Array(5).fill("invalid_input"),
    );
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("addWaiting with a typed phone (AC-19)", () => {
  const add = (country: string, nationalNumber: string) =>
    actions.addWaiting({
      requestId,
      gameId,
      walkUpName: " Ali ",
      phone: { country, nationalNumber },
    });

  it("sends the phone as E.164 and the name trimmed", async () => {
    await add("MY", "12-345 6789");

    expect(rpc).toHaveBeenCalledWith(
      "admin_add_waiting",
      expect.objectContaining({
        walk_up_name: "Ali",
        walk_up_phone: "+60123456789",
      }),
    );
  });

  it("refuses a country the club does not allow before the database", async () => {
    expect(await add("SG", "81234567")).toMatchObject({
      ok: false,
      error: "country_not_allowed",
    });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("saveWaitlistSettings (AC-25)", () => {
  it("saves both settings and refreshes the settings page", async () => {
    const result = await actions.saveWaitlistSettings({ requestId, settings });

    expect(result).toEqual({ ok: true, data: { activityId } });
    expect(rpc).toHaveBeenCalledWith("save_waitlist_settings", {
      request_id: requestId,
      offer_minutes: 30,
      rush_hours: 4,
    });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/settings/payments");
  });

  it("refuses a value past the limits before the database", async () => {
    const result = await actions.saveWaitlistSettings({
      requestId,
      settings: { ...settings, offerMinutes: 14 },
    });

    expect(result).toMatchObject({ ok: false, error: "invalid_input" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("passes on not_allowed for anyone but the owner", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "P0001", message: "not_allowed" },
    });

    expect(
      await actions.saveWaitlistSettings({ requestId, settings }),
    ).toMatchObject({ ok: false, error: "not_allowed" });
  });
});
