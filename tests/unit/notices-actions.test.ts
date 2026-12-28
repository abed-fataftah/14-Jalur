import { beforeEach, describe, expect, it, vi } from "vitest";

// Spec 0009: the notice Server Actions. The database is the boundary, so
// the client, the caller, the reads, the page cache and the event log are
// mocked. What is checked is the action's own work: Zod first, a visitor
// stopped, the wrapper's arguments, the named error, and the events.

const rpc = vi.fn();
const getCaller = vi.fn();
const revalidatePath = vi.fn();
const trackEvent = vi.fn();
const listMyNotices = vi.fn();
const listMessages = vi.fn();
const mayReadMessages = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/auth/caller", () => ({ getCaller }));
vi.mock("@/lib/track", () => ({ trackEvent }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ rpc }),
}));
vi.mock("@/features/notices/queries", () => ({
  listMyNotices,
  listMessages,
  mayReadMessages,
}));

const actions = await import("@/features/notices/actions");

const ID = "00000000-0000-4000-8000-000000000001";
const OTHER_ID = "00000000-0000-4000-8000-000000000002";
const PERSON = { kind: "person", personId: "p1", clubId: "c1" } as const;
const CURSOR = { createdAt: "2026-12-28T10:00:00+00:00", id: ID };
const SETTINGS = {
  gameReminderHours: 24,
  chaseEveryDays: 2,
  quietStart: "22:00",
  quietEnd: "08:00",
};

const refused = (message: string) => ({
  data: null,
  error: { code: "P0001", message },
});
const settings = (change: Partial<typeof SETTINGS>) =>
  actions.saveNoticeSettings({
    requestId: ID,
    settings: { ...SETTINGS, ...change },
  });

beforeEach(() => {
  vi.clearAllMocks();
  getCaller.mockResolvedValue(PERSON);
  mayReadMessages.mockReturnValue(true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("markNoticesRead (AC-16)", () => {
  it("marks exactly the loaded notices and refreshes the bell", async () => {
    rpc.mockResolvedValue({ data: 1, error: null });
    expect(await actions.markNoticesRead({ noticeIds: [ID] })).toEqual({
      ok: true,
      data: { count: 1 },
    });
    expect(rpc).toHaveBeenCalledWith("mark_notices_read", {
      notice_ids: [ID],
    });
    expect(revalidatePath).toHaveBeenCalledWith("/", "layout");
  });

  it.each([[[]], [["nope"]], [Array.from({ length: 31 }, () => ID)]])(
    "refuses a bad list before the database",
    async (noticeIds) => {
      expect(await actions.markNoticesRead({ noticeIds })).toMatchObject({
        error: "invalid_input",
      });
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it("stops a visitor", async () => {
    getCaller.mockResolvedValue({ kind: "visitor" });
    expect(await actions.markNoticesRead({ noticeIds: [ID] })).toMatchObject({
      error: "not_signed_in",
    });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("show more (AC-16, AC-21)", () => {
  it("reads the next page of the caller's own notices", async () => {
    listMyNotices.mockResolvedValue({ notices: [] });
    expect(await actions.showMoreNotices({ cursor: CURSOR })).toMatchObject({
      ok: true,
    });
    expect(listMyNotices).toHaveBeenCalledWith(PERSON, CURSOR);
  });

  it("keeps messages from people who may not read them", async () => {
    mayReadMessages.mockReturnValue(false);
    expect(
      await actions.showMoreMessages({ filter: "all", cursor: CURSOR }),
    ).toMatchObject({ error: "not_allowed" });
    expect(listMessages).not.toHaveBeenCalled();
  });

  it("passes the filter to the messages read", async () => {
    listMessages.mockResolvedValue({ messages: [] });
    await actions.showMoreMessages({ filter: "failed", cursor: CURSOR });
    expect(listMessages).toHaveBeenCalledWith(PERSON, "failed", CURSOR);
  });
});

describe("retryNotice (AC-21)", () => {
  const input = { requestId: ID, noticeId: OTHER_ID };

  it("retries and tracks it", async () => {
    rpc.mockResolvedValue({ data: { activity_id: ID }, error: null });
    expect(await actions.retryNotice(input)).toEqual({
      ok: true,
      data: { activityId: ID },
    });
    expect(trackEvent).toHaveBeenCalledWith("notice_retried");
  });

  it("names the refusal of a second tap", async () => {
    rpc.mockResolvedValue(refused("notice_not_failed"));
    expect(await actions.retryNotice(input)).toMatchObject({
      ok: false,
      error: "notice_not_failed",
    });
    expect(trackEvent).toHaveBeenCalledWith("notice_retry_refused", {
      error: "notice_not_failed",
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("remindUnpaid (AC-12)", () => {
  const input = { requestId: ID, gameId: OTHER_ID };

  it("gives the count and when the messages go", async () => {
    rpc.mockResolvedValue({
      data: { count: 2, activity_id: ID, send_after: CURSOR.createdAt },
      error: null,
    });
    expect(await actions.remindUnpaid(input)).toEqual({
      ok: true,
      data: { count: 2, activityId: ID, sendAfter: CURSOR.createdAt },
    });
    expect(revalidatePath).toHaveBeenCalledWith(`/admin/games/${OTHER_ID}`);
  });

  it.each(["already_reminded_today", "nothing_to_remind"])(
    "names %s",
    async (name) => {
      rpc.mockResolvedValue(refused(name));
      expect(await actions.remindUnpaid(input)).toMatchObject({ error: name });
      expect(trackEvent).toHaveBeenCalledWith("unpaid_remind_refused", {
        error: name,
      });
    },
  );
});

describe("saveNoticeSwitches (AC-17)", () => {
  it("saves both switches and gives back what was saved", async () => {
    rpc.mockResolvedValue({
      data: { remind_games: false, notify_next_game: true },
      error: null,
    });
    const switches = { remindGames: false, notifyNextGame: true };
    expect(await actions.saveNoticeSwitches(switches)).toEqual({
      ok: true,
      data: switches,
    });
    expect(rpc).toHaveBeenCalledWith("save_notice_switches", {
      remind_games: false,
      notify_next_game: true,
    });
  });
});

describe("saveNoticeSettings (AC-23)", () => {
  it("sends the four settings", async () => {
    rpc.mockResolvedValue({ data: { activity_id: ID }, error: null });
    expect(await settings({ gameReminderHours: 72 })).toMatchObject({
      ok: true,
    });
    expect(rpc).toHaveBeenCalledWith("save_notice_settings", {
      request_id: ID,
      game_reminder_hours: 72,
      chase_every_days: 2,
      quiet_start: "22:00",
      quiet_end: "08:00",
    });
  });

  it.each([
    { gameReminderHours: 0 },
    { gameReminderHours: 73 },
    { gameReminderHours: 1.5 },
    { chaseEveryDays: 0 },
    { chaseEveryDays: 8 },
    { quietStart: "24:00" },
    { quietStart: "08:00" },
  ])("refuses %o before the database", async (change) => {
    expect(await settings(change)).toMatchObject({ error: "invalid_input" });
    expect(rpc).not.toHaveBeenCalled();
  });
});
