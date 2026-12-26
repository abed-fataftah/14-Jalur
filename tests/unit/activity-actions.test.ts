import { beforeEach, describe, expect, it, vi } from "vitest";

// Spec 0007: the activity Server Actions. The database is the boundary, so
// the Supabase client, the caller, the record read, the player search, the
// page cache and the event log are mocked. What is checked is the action's
// own work: Zod first, a visitor stopped before the wrapper, the reason sent
// only when there is one, a refusal turned into its named error, and the
// events sent after every try (AC-16).

const rpc = vi.fn();
const getCaller = vi.fn();
const revalidatePath = vi.fn();
const trackEvent = vi.fn();
const listActivity = vi.fn();
const listPlayers = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/auth/caller", () => ({ getCaller }));
vi.mock("@/lib/track", () => ({ trackEvent }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ rpc }),
}));
vi.mock("@/features/activity/queries", () => ({ listActivity }));
vi.mock("@/features/players/queries", () => ({ listPlayers }));

const { searchActivityActors, showMoreActivity, undoActivity } =
  await import("@/features/activity/actions");

const REQUEST_ID = "00000000-0000-4000-8000-000000000001";
const ACTIVITY_ID = "00000000-0000-4000-8000-0000000000e1";
const UNDO_ID = "00000000-0000-4000-8000-0000000000e2";
const PERSON = { kind: "person", personId: "p1", clubId: "c1" } as const;

function refused(name: string) {
  return { data: null, error: { code: "P0001", message: name } };
}

beforeEach(() => {
  vi.clearAllMocks();
  getCaller.mockResolvedValue(PERSON);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("undoActivity (AC-6 to AC-12, AC-16)", () => {
  it("undoes the row and gives both ids", async () => {
    rpc.mockResolvedValue({
      data: { undo_activity_id: UNDO_ID, activity_id: ACTIVITY_ID },
      error: null,
    });

    const result = await undoActivity({
      requestId: REQUEST_ID,
      activityId: ACTIVITY_ID,
    });

    expect(result).toEqual({
      ok: true,
      data: { undoActivityId: UNDO_ID, activityId: ACTIVITY_ID },
    });
    expect(rpc).toHaveBeenCalledWith("undo_activity", {
      request_id: REQUEST_ID,
      activity_id: ACTIVITY_ID,
      reason: undefined,
    });
  });

  it("sends activity_undone once and refreshes every page after a save", async () => {
    rpc.mockResolvedValue({
      data: { undo_activity_id: UNDO_ID, activity_id: ACTIVITY_ID },
      error: null,
    });

    await undoActivity({ requestId: REQUEST_ID, activityId: ACTIVITY_ID });

    expect(trackEvent).toHaveBeenCalledTimes(1);
    expect(trackEvent).toHaveBeenCalledWith("activity_undone");
    expect(revalidatePath).toHaveBeenCalledWith("/", "layout");
  });

  it("sends the trimmed reason (AC-8)", async () => {
    rpc.mockResolvedValue({ data: {}, error: null });

    await undoActivity({
      requestId: REQUEST_ID,
      activityId: ACTIVITY_ID,
      reason: "  wrong amount  ",
    });

    expect(rpc).toHaveBeenCalledWith(
      "undo_activity",
      expect.objectContaining({ reason: "wrong amount" }),
    );
  });

  it("sends no reason when only spaces were typed, so Postgres decides if one is needed", async () => {
    rpc.mockResolvedValue({ data: {}, error: null });

    await undoActivity({
      requestId: REQUEST_ID,
      activityId: ACTIVITY_ID,
      reason: "   ",
    });

    expect(rpc).toHaveBeenCalledWith(
      "undo_activity",
      expect.objectContaining({ reason: undefined }),
    );
  });

  it("sends the same request id again on Retry, so it undoes once", async () => {
    rpc.mockResolvedValue({ data: {}, error: null });
    const input = { requestId: REQUEST_ID, activityId: ACTIVITY_ID };

    await undoActivity(input);
    await undoActivity(input);

    expect(rpc.mock.calls.map(([, args]) => args.request_id)).toEqual([
      REQUEST_ID,
      REQUEST_ID,
    ]);
  });

  it("reads missing ids in the result as empty, never throwing", async () => {
    rpc.mockResolvedValue({ data: null, error: null });

    const result = await undoActivity({
      requestId: REQUEST_ID,
      activityId: ACTIVITY_ID,
    });

    expect(result).toEqual({
      ok: true,
      data: { undoActivityId: "", activityId: "" },
    });
  });

  it.each([
    "activity_not_found",
    "activity_not_undoable",
    "activity_already_undone",
    "undo_changed_since",
    "reason_required",
    "own_payment_not_allowed",
    "payment_already_refunded",
    "not_allowed",
    "spot_taken",
    "already_booked",
    "game_not_open",
    "game_ended",
  ])(
    "turns a refused %s into its named error and sends activity_undo_refused with it (AC-10, AC-16)",
    async (name) => {
      rpc.mockResolvedValue(refused(name));

      const result = await undoActivity({
        requestId: REQUEST_ID,
        activityId: ACTIVITY_ID,
      });

      expect(result).toMatchObject({ ok: false, error: name });
      expect(trackEvent).toHaveBeenCalledTimes(1);
      expect(trackEvent).toHaveBeenCalledWith("activity_undo_refused", {
        error: name,
      });
      expect(revalidatePath).not.toHaveBeenCalled();
    },
  );

  it("turns an unlisted database error into unknown and sends it as unknown", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "XX000", message: "boom" },
    });

    const result = await undoActivity({
      requestId: REQUEST_ID,
      activityId: ACTIVITY_ID,
    });

    expect(result).toEqual({
      ok: false,
      error: "unknown",
      messageKey: "errors.general",
    });
    expect(trackEvent).toHaveBeenCalledWith("activity_undo_refused", {
      error: "unknown",
    });
  });

  it("refuses bad input before the database and sends invalid_input (AC-16)", async () => {
    const result = await undoActivity({
      requestId: REQUEST_ID,
      activityId: "not-a-uuid",
    });

    expect(result).toMatchObject({ ok: false, error: "invalid_input" });
    expect(rpc).not.toHaveBeenCalled();
    expect(getCaller).not.toHaveBeenCalled();
    expect(trackEvent).toHaveBeenCalledWith("activity_undo_refused", {
      error: "invalid_input",
    });
  });

  it("refuses a reason over 200 letters before the database", async () => {
    const result = await undoActivity({
      requestId: REQUEST_ID,
      activityId: ACTIVITY_ID,
      reason: "a".repeat(201),
    });

    expect(result).toMatchObject({ ok: false, error: "invalid_input" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["a visitor", { kind: "visitor" }],
    ["someone who has not finished signing up", { kind: "unfinished" }],
  ])(
    "stops %s before the wrapper and sends not_signed_in (AC-10, AC-16)",
    async (_label, who) => {
      getCaller.mockResolvedValue(who);

      const result = await undoActivity({
        requestId: REQUEST_ID,
        activityId: ACTIVITY_ID,
      });

      expect(result).toMatchObject({ ok: false, error: "not_signed_in" });
      expect(rpc).not.toHaveBeenCalled();
      expect(trackEvent).toHaveBeenCalledWith("activity_undo_refused", {
        error: "not_signed_in",
      });
    },
  );
});

describe("showMoreActivity (AC-4)", () => {
  const cursor = {
    createdAt: "2026-12-26T10:00:00.123456+00:00",
    id: ACTIVITY_ID,
  };

  it("reads the page after the cursor with the same filter", async () => {
    const page = { rows: [], nextCursor: undefined };
    listActivity.mockResolvedValue(page);

    const result = await showMoreActivity({
      filter: { area: "bookings" },
      cursor,
    });

    expect(result).toEqual({ ok: true, data: page });
    expect(listActivity).toHaveBeenCalledWith(
      PERSON,
      { area: "bookings" },
      cursor,
    );
  });

  it("refuses a bad cursor or filter before reading", async () => {
    const badCursor = await showMoreActivity({
      filter: {},
      cursor: { createdAt: "yesterday", id: ACTIVITY_ID },
    });
    const badArea = await showMoreActivity({
      filter: { area: "team" as "cash" },
      cursor,
    });

    expect(badCursor).toMatchObject({ ok: false, error: "invalid_input" });
    expect(badArea).toMatchObject({ ok: false, error: "invalid_input" });
    expect(listActivity).not.toHaveBeenCalled();
  });

  it("refuses a visitor before reading", async () => {
    getCaller.mockResolvedValue({ kind: "visitor" });

    const result = await showMoreActivity({ filter: {}, cursor });

    expect(result).toMatchObject({ ok: false, error: "not_signed_in" });
    expect(listActivity).not.toHaveBeenCalled();
  });
});

describe("searchActivityActors (AC-4)", () => {
  it("finds members through the player search and gives only the person, name and last 4 digits", async () => {
    listPlayers.mockResolvedValue({
      rows: [
        {
          personId: "p2",
          memberId: "m2",
          displayName: "Ali",
          last4: "1234",
          role: "player",
        },
        {
          personId: "p3",
          memberId: "m3",
          displayName: "Alina",
          last4: undefined,
        },
      ],
      nextCursor: undefined,
    });

    const result = await searchActivityActors({ search: "  ali " });

    expect(result).toEqual({
      ok: true,
      data: [
        { personId: "p2", displayName: "Ali", last4: "1234" },
        { personId: "p3", displayName: "Alina", last4: undefined },
      ],
    });
    expect(listPlayers).toHaveBeenCalledWith(PERSON, {
      search: "ali",
      cursor: undefined,
      purpose: "list",
    });
  });

  it("refuses an empty search before searching", async () => {
    const result = await searchActivityActors({ search: "  " });

    expect(result).toMatchObject({ ok: false, error: "invalid_input" });
    expect(listPlayers).not.toHaveBeenCalled();
  });

  it("refuses a visitor before searching", async () => {
    getCaller.mockResolvedValue({ kind: "visitor" });

    const result = await searchActivityActors({ search: "ali" });

    expect(result).toMatchObject({ ok: false, error: "not_signed_in" });
    expect(listPlayers).not.toHaveBeenCalled();
  });
});
