import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Caller, PersonCaller } from "@/lib/auth/caller";

// Spec 0009: the notice read helpers. The database is the boundary, so the
// admin client is mocked. What is checked is this side's work: who never
// reaches a read, rows turned into items, one extra row turned into "Show
// more", and "held until" only while a waiting copy is still held. The reads
// themselves run against the real database in tests/db/notices-*.test.ts.

const rpc = vi.fn();
const single = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => ({
    schema: () => ({ rpc }),
    from: () => ({ select: () => ({ eq: () => ({ single }) }) }),
  }),
}));

const queries = await import("@/features/notices/queries");

const NOW = new Date("2026-12-28T15:00:00Z");
const LATER = "2026-12-29T00:00:00+00:00";
const EARLIER = "2026-12-28T14:00:00+00:00";
const GAME = "00000000-0000-4000-8000-0000000000a1";
const VISITOR: Caller = { kind: "visitor" };
const UNFINISHED: Caller = {
  kind: "unfinished",
  authUserId: "auth-2",
  phone: undefined,
};

function person(change: Partial<PersonCaller> = {}): PersonCaller {
  return {
    kind: "person",
    authUserId: "auth-1",
    personId: "person-1",
    memberId: "member-1",
    clubId: "club-1",
    displayName: "Someone",
    favouritePosition: "any",
    phone: undefined,
    locale: "en",
    role: "player",
    status: "active",
    powers: [],
    ...change,
  };
}
const OWNER = person({ role: "owner" });
const helper = (...powers: PersonCaller["powers"]) =>
  person({ role: "helper", powers });

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function noticeRow(change: Record<string, unknown> = {}) {
  return {
    id: id(1),
    kind: "game_cancelled",
    values: { starts_at: "2026-12-30T13:00:00Z", field_name: "Seed Field" },
    game_id: GAME,
    booking_id: null,
    whatsapp_status: "sent",
    send_after: EARLIER,
    read_at: null,
    created_at: "2026-12-28T14:00:00.123456+00:00",
    ...change,
  };
}

function messageRow(change: Record<string, unknown> = {}) {
  return {
    id: id(1),
    display_name: "Abu",
    last4: "6702",
    about_name: null,
    kind: "game_cancelled",
    whatsapp_status: "failed",
    failure_reason: "not_on_whatsapp",
    send_after: EARLIER,
    status_at: EARLIER,
    created_at: "2026-12-28T14:00:00.123456+00:00",
    ...change,
  };
}

const answer = (data: unknown) => rpc.mockResolvedValue({ data, error: null });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("listMyNotices (AC-16)", () => {
  it.each([VISITOR, UNFINISHED])("reads nothing for $kind", async (caller) => {
    expect(await queries.listMyNotices(caller, undefined)).toEqual({
      items: [],
      nextCursor: undefined,
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("asks only for the caller's own notices in their club (AC-26)", async () => {
    answer([]);

    await queries.listMyNotices(person(), { createdAt: EARLIER, id: id(9) });

    expect(rpc).toHaveBeenCalledWith("system_list_my_notices", {
      viewer_person_id: "person-1",
      club_id: "club-1",
      after_created_at: EARLIER,
      after_id: id(9),
      max_rows: 31,
    });
  });

  it("offers no next page for exactly 30 notices", async () => {
    answer(Array.from({ length: 30 }, (_, n) => noticeRow({ id: id(n + 1) })));

    const page = await queries.listMyNotices(person(), undefined);

    expect(page.items).toHaveLength(30);
    expect(page.nextCursor).toBeUndefined();
  });

  it("keeps a 31st back and starts the next page after the 30th", async () => {
    answer(Array.from({ length: 31 }, (_, n) => noticeRow({ id: id(n + 1) })));

    const page = await queries.listMyNotices(person(), undefined);

    expect(page.items).toHaveLength(30);
    // The full precision matters: a rounded time would skip or repeat rows.
    expect(page.nextCursor).toEqual({
      createdAt: "2026-12-28T14:00:00.123456+00:00",
      id: id(30),
    });
  });

  it.each([
    ["a waiting copy sent later", "waiting", LATER, LATER],
    ["a waiting copy due already", "waiting", EARLIER, undefined],
    ["a sent copy", "sent", LATER, undefined],
  ])("says held until for %s", async (_, status, sendAfter, heldUntil) => {
    // covers: AC-14
    answer([noticeRow({ whatsapp_status: status, send_after: sendAfter })]);

    const page = await queries.listMyNotices(person(), undefined);

    expect(page.items[0]?.heldUntil).toBe(heldUntil);
  });

  it("still lists a notice whose stored values cannot be read", async () => {
    answer([noticeRow({ values: { odd: true }, read_at: EARLIER })]);

    const page = await queries.listMyNotices(person(), undefined);

    expect(page.items[0]).toMatchObject({
      values: undefined,
      href: `/g/${GAME}`,
      read: true,
    });
  });

  it("throws when the read fails, without the database's words", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "XX000", message: "secret detail" },
    });

    await expect(queries.listMyNotices(person(), undefined)).rejects.toThrow(
      /^notices\.list_failed: XX000$/,
    );
  });
});

describe("the bell count (AC-16)", () => {
  it("is 0 for a visitor without asking", async () => {
    expect(await queries.unreadNoticeCount(VISITOR)).toBe(0);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("gives a member their own count", async () => {
    answer(3);
    expect(await queries.unreadNoticeCount(person())).toBe(3);
  });
});

describe("the Messages reads (AC-21)", () => {
  it.each([
    ["a visitor", VISITOR],
    ["a player", person()],
    ["a helper without players", helper("payments", "cash")],
    ["a blocked helper", { ...helper("players"), status: "blocked" as const }],
  ])("reach nothing for %s", async (_, caller) => {
    const page = await queries.listMessages(caller, "all", undefined);

    expect(page).toEqual({ items: [], nextCursor: undefined });
    expect(await queries.failedNoticeCount(caller)).toBe(0);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["failed", true],
    ["all", false],
  ] as const)(
    "reads the %s filter for a helper with players",
    async (filter, failedOnly) => {
      answer([messageRow()]);

      await queries.listMessages(helper("players"), filter, undefined);

      expect(rpc).toHaveBeenCalledWith(
        "system_list_messages",
        expect.objectContaining({
          viewer_person_id: "person-1",
          failed_only: failedOnly,
        }),
      );
    },
  );

  it("turns a row into what the screen shows", async () => {
    answer([
      messageRow({ about_name: "Guest", last4: null }),
      messageRow({
        id: id(2),
        whatsapp_status: "waiting",
        failure_reason: null,
        send_after: LATER,
      }),
    ]);

    const { items } = await queries.listMessages(OWNER, "all", undefined);

    expect(items[0]).toMatchObject({
      displayName: "Abu",
      last4: undefined,
      aboutName: "Guest",
      failureReason: "not_on_whatsapp",
      heldUntil: undefined,
    });
    expect(items[1]).toMatchObject({
      failureReason: undefined,
      heldUntil: LATER,
    });
  });

  it("keeps a 31st message back for the next page", async () => {
    answer(Array.from({ length: 31 }, (_, n) => messageRow({ id: id(n + 1) })));

    const page = await queries.listMessages(OWNER, "failed", undefined);

    expect(page.items).toHaveLength(30);
    expect(page.nextCursor?.id).toBe(id(30));
  });
});

describe("the Remind unpaid state (AC-12)", () => {
  const state = {
    reminded_today: 2,
    at: EARLIER,
    send_after: LATER,
    can_remind: false,
  };

  it.each([
    ["a visitor", VISITOR],
    ["a player", person()],
    ["a helper with only cash", helper("cash")],
  ])("is not read for %s", async (_, caller) => {
    expect(await queries.unpaidReminderState(caller, GAME)).toBeUndefined();
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    [LATER, LATER],
    [EARLIER, undefined],
  ])("with messages due at %s is held until %s", async (due, heldUntil) => {
    answer({ ...state, send_after: due });

    expect(await queries.unpaidReminderState(helper("payments"), GAME)).toEqual(
      { remindedToday: 2, at: EARLIER, heldUntil, canRemind: false },
    );
  });

  it("is undefined for a game outside the club", async () => {
    answer(null);
    expect(await queries.unpaidReminderState(OWNER, GAME)).toBeUndefined();
  });
});

describe("the switches and settings reads (AC-17, AC-23)", () => {
  it("gives a member both switches", async () => {
    answer({ remind_games: false, notify_next_game: true });

    expect(await queries.noticeSwitches(person())).toEqual({
      remindGames: false,
      notifyNextGame: true,
    });
  });

  it("gives the owner quiet hours without seconds", async () => {
    single.mockResolvedValue({
      data: {
        game_reminder_hours: 24,
        chase_every_days: 2,
        quiet_start: "22:00:00",
        quiet_end: "08:00:00",
      },
      error: null,
    });

    expect(await queries.noticeSettings(OWNER)).toEqual({
      gameReminderHours: 24,
      chaseEveryDays: 2,
      quietStart: "22:00",
      quietEnd: "08:00",
    });
  });

  it.each([
    ["a visitor", VISITOR],
    ["a helper with every notice power", helper("players", "payments")],
    ["an owner who was removed", person({ role: "owner", status: "removed" })],
  ])("never reads the settings for %s", async (_, caller) => {
    expect(await queries.noticeSettings(caller)).toBeUndefined();
    expect(single).not.toHaveBeenCalled();
  });
});
